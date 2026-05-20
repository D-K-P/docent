/**
 * Tool: finds pages within one doc source. Iterates each source's
 * substrates (llms-txt, sitemap, types) and returns a unified shape so
 * the caller never has to branch on which substrate produced a hit.
 *
 * Return shape carries `url` (always full) plus substrate-specific
 * extras: `description` and `section` for llms.txt, `last_modified` for
 * sitemap, plus a `via` tag on every hit naming its substrate. The
 * assistant pattern-matches what's there.
 *
 * Every response carries a `coverage` signal — strong / weak / none —
 * so the assistant can refuse to confabulate when the docs probably
 * don't cover the topic, instead of stretching a low-score result.
 */
import { findSubstrate, type Registry, type SubstrateKind } from "../registry.js";
import type { IndexEntry } from "../parser.js";
import type { SitemapUrlEntry } from "../sitemap-parser.js";
import {
  loadIndex,
  type IndexCache,
  type LoadIndexInput,
} from "../index-pipeline.js";
import {
  loadSitemap,
  type SitemapCache,
  type LoadSitemapInput,
} from "../sitemap-pipeline.js";
import {
  loadPage,
  type PageCache,
  type LoadPageInput,
} from "../page-pipeline.js";
import { ToolError } from "../tool-error.js";
import {
  MAX_SEARCH_RESULTS,
  FOCUSED_SEARCH_RESULTS,
  DOMINANCE_RATIO,
  SEARCH_NEXT_STEP,
} from "../limits.js";
import { filterDead, resolveSource } from "../pipeline-helpers.js";
import type { DeadUrlSet } from "../dead-urls.js";
import type { SourceHealth } from "../source-health.js";
import { deriveDescription } from "../page-derivations.js";

export type SearchPagesInput = {
  slug: string;
  registry: Registry;
  inScope: ReadonlyArray<string>;
  /** Cache for llms.txt-backed sources. Optional — a fresh empty Map is used when omitted. */
  indexCache?: IndexCache;
  /** Cache for sitemap-backed sources. Optional — a fresh empty Map is used when omitted. */
  sitemapCache?: SitemapCache;
  /**
   * Page-level cache. When present, search results whose URL is already
   * cached get a free `enrichment` field with `source: "cache"`. When
   * `with_excerpts: true`, this is the cache the parallel page fetches
   * write into — so a follow-up `get_page_outline` is a cache hit.
   */
  pageCache?: PageCache;
  /**
   * Test convenience: a single cache passed in place of indexCache /
   * sitemapCache. The dispatcher routes it to whichever substrate the
   * source uses. Production callers should pass typed caches above.
   */
  cache?: IndexCache | SitemapCache;
  deadUrls?: DeadUrlSet;
  health?: SourceHealth;
  query?: string;
  category?: string;
  /**
   * Explicit Batch Fetch (see DECISIONS.md). When true, fetches page
   * outlines for the top results in parallel — bounded by FOCUSED_SEARCH_RESULTS,
   * so at most that many additional fetches — and surfaces a one-line
   * `enrichment.excerpt` on each. Default false. Adds ~1 round-trip
   * of latency.
   */
  with_excerpts?: boolean;
  fetcher?: LoadIndexInput["fetcher"] | LoadSitemapInput["fetcher"];
};

/**
 * One-line excerpt attached to a search hit, with provenance about how
 * it was sourced. `cache` means the page was already in this session's
 * page cache — the excerpt costs nothing extra. `fetch` means it was
 * pulled live by the Explicit Batch Fetch carve-out (see DECISIONS.md).
 *
 * `fetched_at` is the **page's** fetch timestamp, not the search call's,
 * so a cached excerpt doesn't masquerade under a fresh timestamp.
 */
export type Enrichment = {
  excerpt: string;
  source: "cache" | "fetch";
  fetched_at: string;
};

export type PageHit = {
  url: string;
  /** Path component of the URL, populated for both substrates so the
   * assistant can reason about either form without parsing. */
  path: string;
  title: string;
  /** Substrate this hit came from. The assistant can use this to weight
   *  results across substrates when multiple are present on a source. */
  via?: SubstrateKind;
  /** llms.txt sources only — vendor-supplied description if present. */
  description?: string;
  /** llms.txt sources only — top-level section / category. */
  section?: string;
  /** sitemap sources only — when the vendor sitemap declares it. */
  last_modified?: string;
  /**
   * Optional one-line snippet of the page body. Present when the page
   * was already cached this session, or when `with_excerpts: true` was
   * passed. Always carries provenance about how it was sourced.
   */
  enrichment?: Enrichment;
};

export type Coverage = "strong" | "weak" | "none";

/** Per-substrate coverage signal. Reports how each substrate of the
 *  source contributed to this query. v0.2 search_pages dispatches to
 *  one page-shaped substrate (llms-txt or sitemap) so the map carries
 *  one entry; types substrate hits live behind search_code_blocks. */
export type SubstrateCoverage = Partial<Record<SubstrateKind, Coverage>>;

export type SearchPagesResult = {
  source: string;
  source_url: string;
  tier: "official" | "community";
  fetched_at: string;
  /** Sitemap sources only — the host the paths are relative to. */
  base_url?: string;
  total_pages: number;
  filter: { query?: string; category?: string };
  pages: PageHit[];
  coverage: Coverage;
  coverage_reason: string;
  substrate_coverage?: SubstrateCoverage;
  next_step: string;
  truncated?: true;
};

const QUERY_TOKEN_SEPARATORS = /[\s._\-/]+/;

function tokenise(query: string): string[] {
  // Split on whitespace, code-shaped separators (`.`, `_`, `-`, `/`),
  // and camelCase boundaries so `wait.createToken` matches `/docs/wait`
  // and `/api/create-token`, and `streamText` matches `/stream-text`.
  return query
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(QUERY_TOKEN_SEPARATORS)
    .filter(Boolean);
}

function scoreLlmsEntry(entry: IndexEntry, tokens: ReadonlyArray<string>): number {
  const haystack =
    `${entry.section} ${entry.title} ${entry.description} ${entry.url}`.toLowerCase();
  let score = 0;
  for (const t of tokens) {
    if (haystack.includes(t)) score++;
  }
  return score;
}

function synthesiseTitle(path: string): string {
  const segments = path.split("/").filter(Boolean);
  const last = segments[segments.length - 1] ?? "";
  if (!last) return "";
  return last.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function pathFromLoc(loc: string, baseUrl: string): string {
  if (loc.startsWith(baseUrl)) {
    return loc.slice(baseUrl.length) || "/";
  }
  try {
    return new URL(loc).pathname;
  } catch {
    return loc;
  }
}

/**
 * Best-effort path extraction. Used for llms.txt entries where we
 * have a full URL but want to surface a `path` field too, so callers
 * can reason about either form without parsing.
 */
function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

/**
 * Same canonicalisation page-pipeline does on insert into the page
 * cache (`new URL(url).toString()`). Returning null on malformed URLs
 * keeps the lazy-enrichment lookup honest — we'd rather miss a hit
 * than crash search.
 */
function canonicalUrl(url: string): string | null {
  try {
    return new URL(url).toString();
  } catch {
    return null;
  }
}

/**
 * Two-pass enrichment of search results:
 *
 *   Pass 1 (lazy, free, always on when pageCache is provided): if the
 *     hit's URL is already in the page cache, attach an excerpt with
 *     `source: "cache"` and the **page's** original `fetched_at`. No
 *     network call. Reproducibility-safe — same query in a fresh
 *     session gives the unenriched response, but the cached
 *     enrichment is honestly tagged when present.
 *
 *   Pass 2 (with_excerpts, opt-in): fetches outlines for results not
 *     already enriched, in parallel, bounded by FOCUSED_SEARCH_RESULTS.
 *     This is the first member of the Explicit Batch Fetch carve-out
 *     class (see DECISIONS.md).
 *
 * Failures in pass 2 (404, vendor_unreachable, timeout) are swallowed
 * silently — that hit just stays unenriched. We don't want a flaky
 * enrichment fetch to break the whole search response.
 */
async function enrichPages(
  pages: PageHit[],
  input: SearchPagesInput,
): Promise<PageHit[]> {
  if (!input.pageCache) return pages;
  const cache = input.pageCache;

  const lazyEnriched: PageHit[] = pages.map((p) => {
    const canonical = canonicalUrl(p.url);
    if (!canonical) return p;
    const cached = cache.get(canonical);
    if (!cached) return p;
    const excerpt = deriveDescription(cached.parsed);
    if (!excerpt) return p;
    return {
      ...p,
      enrichment: {
        excerpt,
        source: "cache",
        fetched_at: cached.fetchedAt.toISOString(),
      },
    };
  });

  if (!input.with_excerpts) return lazyEnriched;

  return Promise.all(
    lazyEnriched.map(async (p) => {
      if (p.enrichment) return p;
      try {
        const loaded = await loadPage({
          slug: input.slug,
          url: p.url,
          registry: input.registry,
          inScope: input.inScope,
          cache,
          deadUrls: input.deadUrls,
          health: input.health,
          fetcher: input.fetcher as LoadPageInput["fetcher"] | undefined,
        });
        const excerpt = deriveDescription(loaded.parsed);
        if (!excerpt) return p;
        return {
          ...p,
          enrichment: {
            excerpt,
            source: "fetch",
            fetched_at: loaded.fetchedAt.toISOString(),
          },
        };
      } catch {
        return p;
      }
    }),
  );
}

function scoreSitemapEntry(
  path: string,
  title: string,
  tokens: ReadonlyArray<string>,
): number {
  const haystack = `${path} ${title}`.toLowerCase();
  let score = 0;
  for (const t of tokens) {
    if (haystack.includes(t)) score++;
  }
  return score;
}

/**
 * Confidence-gated cap: tighten to FOCUSED when the top result clearly
 * dominates the runner-up. Tightly clustered scores keep the full cap
 * so we don't drop the real match for a noisy front-runner.
 */
function pickCap(top: number, second: number): number {
  return second > 0 && top >= second * DOMINANCE_RATIO
    ? FOCUSED_SEARCH_RESULTS
    : MAX_SEARCH_RESULTS;
}

function classifyCoverage(
  pageCount: number,
  topScore: number,
  queryTokenCount: number,
): { coverage: Coverage; reason: string } {
  if (pageCount === 0) {
    return {
      coverage: "none",
      reason: "No pages matched. The docs may not cover this topic — surface that to the user instead of stretching a low-score guess.",
    };
  }
  // Coverage is purely a top-relevance signal. The score floor already
  // dropped noise before classification, so surviving pages are at
  // least half the top score — "few results" just means "few legitimate
  // candidates", not "low confidence". A niche-but-canonical topic with
  // exactly one match (e.g. a single license page that fully matches
  // the query) is strong, not weak.
  const halfTokens = Math.ceil(queryTokenCount / 2);
  const topTooLow = queryTokenCount > 1 && topScore < halfTokens;
  if (topTooLow) {
    return {
      coverage: "weak",
      reason: `Top result matches ${topScore}/${queryTokenCount} query tokens — the docs may use different wording or not cover this directly. Treat as suggestive, not authoritative.`,
    };
  }
  return {
    coverage: "strong",
    reason:
      queryTokenCount > 0
        ? `Top result matches ${topScore}/${queryTokenCount} query tokens with ${pageCount} candidate(s) above the score floor.`
        : `${pageCount} page(s) matched the category filter.`,
  };
}

async function searchLlmsTxt(
  input: SearchPagesInput,
  loaded: Awaited<ReturnType<typeof loadIndex>>,
): Promise<SearchPagesResult> {
  const entry = input.registry[input.slug]!;

  let resolvedCategory: string | undefined;
  if (input.category) {
    const seen = new Set<string>();
    for (const e of loaded.parsed.entries) seen.add(e.section);
    const known = [...seen].find(
      (n) => n.toLowerCase() === input.category!.toLowerCase(),
    );
    if (!known) {
      const sample = [...seen]
        .slice(0, 10)
        .map((n) => `"${n}"`)
        .join(", ");
      throw new ToolError(
        "unknown_category",
        `Unknown category "${input.category}" for ${entry.name}. ` +
          `Known categories include: ${sample}${seen.size > 10 ? ", …" : ""}. ` +
          `Call get_doc_index to see the full list, then retry search_pages with a category from there.`,
      );
    }
    resolvedCategory = known;
  }

  let candidates: ReadonlyArray<IndexEntry> = loaded.parsed.entries;
  if (resolvedCategory) {
    candidates = candidates.filter((e) => e.section === resolvedCategory);
  }
  candidates = filterDead(candidates, (e) => e.url, input.deadUrls);

  let cap = MAX_SEARCH_RESULTS;
  let pagesOrdered: ReadonlyArray<IndexEntry> = candidates;
  let topScore = 0;
  let queryTokenCount = 0;

  if (input.query) {
    const tokens = tokenise(input.query);
    queryTokenCount = tokens.length;
    if (tokens.length > 0) {
      const scored = candidates
        .map((e) => ({ entry: e, score: scoreLlmsEntry(e, tokens) }))
        .filter((s) => s.score > 0);
      scored.sort((a, b) => b.score - a.score);
      const bestScore = scored[0]?.score ?? 0;
      const floor = Math.max(1, Math.ceil(bestScore / 2));
      const passed = scored.filter((s) => s.score >= floor);
      pagesOrdered = passed.map((s) => s.entry);
      topScore = bestScore;
      cap = pickCap(passed[0]?.score ?? 0, passed[1]?.score ?? 0);
    }
  }

  // Explicit Batch Fetch: when with_excerpts is on, force the focused
  // cap so the bounded fan-out factor (= cap) stays declared and tight.
  if (input.with_excerpts) cap = FOCUSED_SEARCH_RESULTS;

  const truncated = pagesOrdered.length > cap;
  const slice = truncated ? pagesOrdered.slice(0, cap) : [...pagesOrdered];

  const rawPages: PageHit[] = slice.map((e) => {
    const hit: PageHit = { url: e.url, path: pathOf(e.url), title: e.title };
    if (e.description) hit.description = e.description;
    if (e.section) hit.section = e.section;
    return hit;
  });
  const pages = await enrichPages(rawPages, input);

  const cov = classifyCoverage(pages.length, topScore, queryTokenCount);
  for (const p of pages) p.via = "llms-txt";
  const result: SearchPagesResult = {
    source: entry.name,
    source_url: loaded.source,
    tier: entry.tier,
    fetched_at: loaded.fetchedAt.toISOString(),
    substrate_coverage: { "llms-txt": cov.coverage },
    total_pages: loaded.parsed.entries.length,
    filter: {
      ...(resolvedCategory ? { category: resolvedCategory } : {}),
      ...(input.query ? { query: input.query } : {}),
    },
    pages,
    coverage: cov.coverage,
    coverage_reason: cov.reason,
    next_step: SEARCH_NEXT_STEP,
  };
  if (truncated) result.truncated = true;
  return result;
}

async function searchSitemap(
  input: SearchPagesInput,
  loaded: Awaited<ReturnType<typeof loadSitemap>>,
): Promise<SearchPagesResult> {
  if (!input.query) {
    throw new ToolError(
      "missing_query",
      "search_pages on a sitemap source needs a `query`. Pass keywords from the user's question.",
    );
  }
  const entry = input.registry[input.slug]!;
  const liveUrls = filterDead(loaded.urls, (u) => u.loc, input.deadUrls);
  const tokens = tokenise(input.query);

  const scored: { entry: SitemapUrlEntry; path: string; title: string; score: number }[] =
    liveUrls
      .map((u) => {
        const path = pathFromLoc(u.loc, loaded.base_url);
        const title = synthesiseTitle(path);
        const score = scoreSitemapEntry(path, title, tokens);
        return { entry: u, path, title, score };
      })
      .filter((s) => s.score > 0);

  scored.sort((a, b) => b.score - a.score);

  const bestScore = scored[0]?.score ?? 0;
  const floor = Math.max(1, Math.ceil(bestScore / 2));
  const aboveFloor = scored.filter((s) => s.score >= floor);
  let cap = pickCap(aboveFloor[0]?.score ?? 0, aboveFloor[1]?.score ?? 0);
  // Explicit Batch Fetch: with_excerpts on → force focused cap.
  if (input.with_excerpts) cap = FOCUSED_SEARCH_RESULTS;

  const truncated = aboveFloor.length > cap;
  const limited = truncated ? aboveFloor.slice(0, cap) : aboveFloor;

  const rawPages: PageHit[] = limited.map((s) => {
    const hit: PageHit = { url: s.entry.loc, path: s.path, title: s.title };
    if (s.entry.lastmod) hit.last_modified = s.entry.lastmod;
    return hit;
  });
  const pages = await enrichPages(rawPages, input);

  const cov = classifyCoverage(pages.length, bestScore, tokens.length);
  for (const p of pages) p.via = "sitemap";

  const result: SearchPagesResult = {
    source: entry.name,
    source_url: loaded.source_url,
    tier: entry.tier,
    fetched_at: loaded.fetchedAt.toISOString(),
    substrate_coverage: { sitemap: cov.coverage },
    base_url: loaded.base_url,
    total_pages: loaded.urls.length,
    filter: { query: input.query },
    pages,
    coverage: cov.coverage,
    coverage_reason: cov.reason,
    next_step: SEARCH_NEXT_STEP,
  };
  if (truncated) result.truncated = true;
  return result;
}

export async function searchPages(input: SearchPagesInput): Promise<SearchPagesResult> {
  if (!input.query && !input.category) {
    throw new ToolError(
      "missing_query_or_category",
      "search_pages needs at least one of `query` or `category`. " +
        "Call get_doc_index for a category overview, then come back here with the keywords or category you want to search.",
    );
  }

  // Resolve the source up front so we throw the same out_of_scope /
  // unknown_slug errors the load functions would, and we know which
  // substrate to dispatch to.
  const { entry } = resolveSource(input.slug, input.registry, input.inScope);

  if (findSubstrate(entry, "llms-txt")) {
    const loaded = await loadIndex({
      slug: input.slug,
      registry: input.registry,
      inScope: input.inScope,
      cache: (input.indexCache ?? (input.cache as IndexCache | undefined)) ?? new Map(),
      health: input.health,
      fetcher: input.fetcher as LoadIndexInput["fetcher"] | undefined,
    });
    return searchLlmsTxt(input, loaded);
  }

  const loaded = await loadSitemap({
    slug: input.slug,
    registry: input.registry,
    inScope: input.inScope,
    cache: (input.sitemapCache ?? (input.cache as SitemapCache | undefined)) ?? new Map(),
    health: input.health,
    fetcher: input.fetcher as LoadSitemapInput["fetcher"] | undefined,
  });
  return searchSitemap(input, loaded);
}

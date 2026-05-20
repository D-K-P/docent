/**
 * Page-level pipeline: domain check → fetch → injection scan → parse →
 * section → cache. Used by all page-level tools so trust checks happen
 * in identical order and each page is parsed exactly once per session.
 *
 * Empty pages (sub-EMPTY_BODY_THRESHOLD body after parsing) yield a
 * synthetic _root section carrying a hint, so the caller never receives
 * a silently empty response.
 */
import type { Registry } from "./registry.js";
import { checkDomain } from "./domain-check.js";
import type { Fetcher } from "./fetcher.js";
import { parsePage, type ParsedPage } from "./page-parser.js";
import {
  buildSectionTree,
  ROOT_HEADING_PATH,
  type SectionTree,
} from "./sectioner.js";
import { ToolError } from "./tool-error.js";
import { fetchAndScan, makeAllowlistFetcher, resolveSource } from "./pipeline-helpers.js";
import { LruCache, type CacheLike } from "./lru.js";
import { CACHE_CAPACITY, EMPTY_BODY_THRESHOLD, estimateTokens } from "./limits.js";
import type { DeadUrlSet } from "./dead-urls.js";
import type { SourceHealth } from "./source-health.js";

const EMPTY_HINT =
  "(This page returned no readable content — likely a navigation stub, a redirect target, or a section index. Pick a different URL from search_doc_pages or search_site_pages.)";

export type LoadedPage = {
  url: string;
  parsed: ParsedPage;
  tree: SectionTree;
  empty: boolean;
  fetchedAt: Date;
};

export type PageCache = CacheLike<string, LoadedPage>;
export const createPageCache = (): PageCache =>
  new LruCache<string, LoadedPage>(CACHE_CAPACITY);

export type LoadPageInput = {
  slug: string;
  url: string;
  registry: Registry;
  inScope: ReadonlyArray<string>;
  cache: PageCache;
  deadUrls?: DeadUrlSet;
  health?: SourceHealth;
  fetcher?: Fetcher;
};

export async function loadPage({
  slug,
  url,
  registry,
  inScope,
  cache,
  deadUrls,
  health,
  fetcher,
}: LoadPageInput): Promise<LoadedPage> {
  const { entry } = resolveSource(slug, registry, inScope);

  const check = checkDomain(url, entry.approved_domains);
  if (!check.ok) {
    throw new ToolError(
      "url_refused",
      `Refusing to fetch ${url}: ${check.reason}. ` +
        `Only URLs on approved_domains for "${slug}" are allowed — call search_pages with the topic terms to find a URL on the registered hosts.`,
    );
  }

  const canonical = check.url.toString();
  const cached = cache.get(canonical);
  if (cached) return cached;

  const effectiveFetcher = fetcher ?? makeAllowlistFetcher(entry.approved_domains);
  const raw = await fetchAndScan(canonical, effectiveFetcher, {
    kind: "page",
    slug,
    deadUrls,
    health,
  });

  const parsed = parsePage(raw);
  const stripped = parsed.body.trim();
  const empty = stripped.length < EMPTY_BODY_THRESHOLD;

  let tree: SectionTree;
  if (empty) {
    const emptyParsed: ParsedPage = {
      ...parsed,
      body: EMPTY_HINT,
      headings: [],
    };
    tree = buildSectionTree(emptyParsed);
    const root = tree.get(ROOT_HEADING_PATH);
    if (root) {
      root.parts = [
        {
          part: 1,
          total_parts: 1,
          text: EMPTY_HINT,
          tokens: estimateTokens(EMPTY_HINT),
          code_blocks: [],
        },
      ];
    }
  } else {
    tree = buildSectionTree(parsed);
  }

  const loaded: LoadedPage = {
    url: canonical,
    parsed,
    tree,
    empty,
    fetchedAt: new Date(),
  };
  cache.set(canonical, loaded);
  return loaded;
}

/**
 * Page-level pipeline: domain check → fetch → injection scan → parse →
 * chunk → cache. Used by both get_page_outline and get_page_chunk so the
 * order of trust checks is identical and pages are parsed exactly once per
 * session.
 *
 * Empty pages (sub-200-char body after parsing) yield a synthetic _root
 * chunk carrying a hint, so the caller never receives a silently empty
 * response.
 */
import type { Registry } from "./registry.js";
import { checkDomain } from "./domain-check.js";
import {
  fetchText as defaultFetchText,
  FetchError,
  type Fetcher,
} from "./fetcher.js";
import { scanForInjection } from "./injection-scan.js";
import { parsePage, type ParsedPage } from "./page-parser.js";
import {
  buildSectionTree,
  ROOT_HEADING_PATH,
  type SectionTree,
} from "./sectioner.js";
import { ToolError } from "./tool-error.js";

const EMPTY_THRESHOLD = 200;
const EMPTY_HINT =
  "(This page returned no readable content — likely a navigation stub, a redirect target, or a section index. Pick a different URL from get_api_index.)";

export type LoadedPage = {
  url: string;
  parsed: ParsedPage;
  tree: SectionTree;
  empty: boolean;
  fetchedAt: Date;
};

export type PageCache = Map<string, LoadedPage>;

export type LoadPageInput = {
  slug: string;
  url: string;
  registry: Registry;
  inScope: ReadonlyArray<string>;
  cache: PageCache;
  fetcher?: Fetcher;
};

export async function loadPage({
  slug,
  url,
  registry,
  inScope,
  cache,
  fetcher = defaultFetchText,
}: LoadPageInput): Promise<LoadedPage> {
  if (!inScope.includes(slug)) {
    throw new ToolError(
      `Source "${slug}" is not in scope. Call list_docs to see available sources.`,
    );
  }
  const entry = registry[slug];
  if (!entry) {
    throw new ToolError(`Unknown source slug: "${slug}".`);
  }

  const check = checkDomain(url, entry.approved_domains);
  if (!check.ok) {
    throw new ToolError(
      `Refusing to fetch ${url}: ${check.reason}. ` +
        `Only URLs on approved_domains for "${slug}" are allowed.`,
    );
  }

  const canonical = check.url.toString();
  const cached = cache.get(canonical);
  if (cached) return cached;

  let raw: string;
  try {
    raw = await fetcher(canonical);
  } catch (err) {
    const msg = err instanceof FetchError ? err.message : (err as Error).message;
    throw new ToolError(`Could not fetch ${url}: ${msg}`);
  }

  const scan = scanForInjection(raw);
  if (scan.hit) {
    const names = scan.matches.map((m) => m.pattern).join(", ");
    const samples = scan.matches
      .slice(0, 3)
      .map((m) => `[${m.pattern}] ${m.sample}`)
      .join(" | ");
    process.stderr.write(
      `[docent] injection refused: ${url} — ${names} :: ${samples}\n`,
    );
    throw new ToolError(
      `Refusing to return ${url} — injection patterns detected (${names}). ` +
        `The vendor doc page may have been compromised; report to the docent registry tracker.`,
    );
  }

  const parsed = parsePage(raw);
  const stripped = parsed.body.trim();
  const empty = stripped.length < EMPTY_THRESHOLD;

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
          tokens: Math.ceil(EMPTY_HINT.length / 4),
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

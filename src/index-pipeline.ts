/**
 * Index-level pipeline: fetch the source's `llms.txt`, scan for injection,
 * parse it, cache the parsed result. Used by both `get_doc_index` and
 * `search_doc_pages` so the order of trust checks is identical and each
 * source is fetched at most once per session.
 *
 * Mirrors the page-pipeline shape so trust gates and caching behaviour
 * stay symmetrical between index-level and page-level reads.
 */
import { findSubstrate, type Registry } from "./registry.js";
import type { Fetcher } from "./fetcher.js";
import { parseLlmsTxt, type ParsedIndex } from "./parser.js";
import { ToolError } from "./tool-error.js";
import { fetchAndScan, makeAllowlistFetcher, resolveSource } from "./pipeline-helpers.js";
import { LruCache, type CacheLike } from "./lru.js";
import { CACHE_CAPACITY } from "./limits.js";
import type { SourceHealth } from "./source-health.js";

export type CachedIndex = { parsed: ParsedIndex; fetchedAt: Date };
export type IndexCache = CacheLike<string, CachedIndex>;
export const createIndexCache = (): IndexCache =>
  new LruCache<string, CachedIndex>(CACHE_CAPACITY);

export type LoadIndexInput = {
  slug: string;
  registry: Registry;
  inScope: ReadonlyArray<string>;
  cache: IndexCache;
  health?: SourceHealth;
  fetcher?: Fetcher;
};

export type LoadedIndex = {
  slug: string;
  parsed: ParsedIndex;
  source: string;
  fetchedAt: Date;
};

export async function loadIndex({
  slug,
  registry,
  inScope,
  cache,
  health,
  fetcher,
}: LoadIndexInput): Promise<LoadedIndex> {
  const { entry } = resolveSource(slug, registry, inScope);
  const effectiveFetcher = fetcher ?? makeAllowlistFetcher(entry.approved_domains);
  const llmsTxtSubstrate = findSubstrate(entry, "llms-txt");
  if (!llmsTxtSubstrate) {
    throw new ToolError(
      "no_llms_txt_url",
      `Source "${slug}" has no llms-txt substrate. Call list_docs to see which sources support llms.txt.`,
    );
  }
  const llmsTxtUrl = llmsTxtSubstrate.url;

  const cached = cache.get(slug);
  if (cached) {
    return {
      slug,
      parsed: cached.parsed,
      source: llmsTxtUrl,
      fetchedAt: cached.fetchedAt,
    };
  }

  const raw = await fetchAndScan(llmsTxtUrl, effectiveFetcher, {
    kind: "index",
    slug,
    health,
  });
  const parsed = parseLlmsTxt(raw);
  const fetchedAt = new Date();
  cache.set(slug, { parsed, fetchedAt });

  return { slug, parsed, source: llmsTxtUrl, fetchedAt };
}

/**
 * Index-level pipeline: fetch the source's `llms.txt`, scan for injection,
 * parse it, cache the parsed result. Used by both `get_doc_index` and
 * `search_doc_pages` so the order of trust checks is identical and each
 * source is fetched at most once per session.
 *
 * Mirrors the page-pipeline shape so trust gates and caching behaviour
 * stay symmetrical between index-level and page-level reads.
 */
import type { Registry } from "./registry.js";
import { fetchText as defaultFetchText, type Fetcher } from "./fetcher.js";
import { parseLlmsTxt, type ParsedIndex } from "./parser.js";
import { ToolError } from "./tool-error.js";
import { fetchAndScan, resolveSource } from "./pipeline-helpers.js";
import { LruCache, type CacheLike } from "./lru.js";
import { CACHE_CAPACITY } from "./limits.js";

export type IndexCache = CacheLike<string, ParsedIndex>;
export const createIndexCache = (): IndexCache =>
  new LruCache<string, ParsedIndex>(CACHE_CAPACITY);

export type LoadIndexInput = {
  slug: string;
  registry: Registry;
  inScope: ReadonlyArray<string>;
  cache: IndexCache;
  fetcher?: Fetcher;
};

export type LoadedIndex = {
  slug: string;
  parsed: ParsedIndex;
  source: string;
};

export async function loadIndex({
  slug,
  registry,
  inScope,
  cache,
  fetcher = defaultFetchText,
}: LoadIndexInput): Promise<LoadedIndex> {
  const { entry } = resolveSource(slug, registry, inScope);
  const llmsTxtUrl = entry.llms_txt_url;
  if (!llmsTxtUrl) {
    throw new ToolError(
      "no_llms_txt_url",
      `Source "${slug}" has no llms_txt_url registered. Use search_site_pages instead, or call list_docs to see which sources support llms.txt.`,
    );
  }

  const cached = cache.get(slug);
  if (cached) {
    return { slug, parsed: cached, source: llmsTxtUrl };
  }

  const raw = await fetchAndScan(llmsTxtUrl, fetcher);
  const parsed = parseLlmsTxt(raw);
  cache.set(slug, parsed);

  return { slug, parsed, source: llmsTxtUrl };
}

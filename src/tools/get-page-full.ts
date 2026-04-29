/**
 * Tool: returns an entire docs page wrapped in a single <docent:doc>
 * envelope. Deliberate fallback — every routine read should still go
 * through get_page_outline + get_page_section so the model walks the doc
 * structurally and stays inside the per-section token budget. This tool
 * exists for high-stakes verification, multi-section claims, and the rare
 * case where section navigation has genuinely failed.
 *
 * Reuses the page pipeline (domain check, injection scan, parse, cache),
 * so calling this after get_page_outline on the same URL is free.
 */
import type { Registry } from "../registry.js";
import { spotlight } from "../spotlight.js";
import {
  loadPage,
  type LoadPageInput,
  type PageCache,
} from "../page-pipeline.js";

export type GetPageFullInput = {
  slug: string;
  url: string;
  registry: Registry;
  inScope: ReadonlyArray<string>;
  cache: PageCache;
  fetcher?: LoadPageInput["fetcher"];
};

export type GetPageFullResult = {
  source: string;
  url: string;
  text: string;
  tokens: number;
  empty?: true;
};

const EMPTY_HINT =
  "(This page returned no readable content — likely a navigation stub, a redirect target, or a section index. Pick a different URL from search_doc_pages.)";

export async function getPageFull(
  input: GetPageFullInput,
): Promise<GetPageFullResult> {
  const loaded = await loadPage(input);
  const entry = input.registry[input.slug]!;

  const content = loaded.empty ? EMPTY_HINT : loaded.parsed.body;
  const text = spotlight({
    source_entry: entry,
    source_url: loaded.url,
    content,
    fetchedAt: loaded.fetchedAt,
    empty: loaded.empty,
  });

  const result: GetPageFullResult = {
    source: entry.name,
    url: loaded.url,
    text,
    tokens: Math.ceil(content.length / 4),
  };
  if (loaded.empty) result.empty = true;
  return result;
}

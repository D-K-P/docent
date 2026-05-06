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
import { MAX_FULL_PAGE_TOKENS, estimateTokens } from "../limits.js";
import { ToolError } from "../tool-error.js";
import type { DeadUrlSet } from "../dead-urls.js";

export type GetPageFullInput = {
  slug: string;
  url: string;
  registry: Registry;
  inScope: ReadonlyArray<string>;
  cache: PageCache;
  deadUrls?: DeadUrlSet;
  health?: LoadPageInput["health"];
  fetcher?: LoadPageInput["fetcher"];
};

export type GetPageFullResult = {
  source: string;
  url: string;
  tier: "official" | "community";
  source_type: "llms-txt" | "sitemap";
  fetched_at: string;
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
  const tokens = estimateTokens(content);

  // Soft cap. Whole-page reads are the deliberate fallback, but a 25k+
  // token dump is exactly the failure mode that pushes assistants to
  // page through huge response files. Refuse and route to outline +
  // section, naming the top-level headings so the next call is obvious.
  // (We pay the fetch cost before we can refuse — Content-Length on docs
  // hosts is unreliable enough that a pre-fetch HEAD wouldn't be cheap.)
  if (!loaded.empty && tokens > MAX_FULL_PAGE_TOKENS) {
    const topHeadings = [...loaded.tree.values()]
      .filter((s) => s.level <= 2 && s.heading_path !== "")
      .slice(0, 8)
      .map((s) => `"${s.heading_path}"`)
      .join(", ");
    throw new ToolError(
      "page_too_large",
      `Page is ${tokens.toLocaleString()} tokens (cap: ${MAX_FULL_PAGE_TOKENS.toLocaleString()}). ` +
        `Use get_page_outline to see the heading tree, then get_page_section for the part you need. ` +
        `Top-level headings here: ${topHeadings}.`,
    );
  }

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
    tier: entry.tier,
    source_type: entry.source_type,
    fetched_at: loaded.fetchedAt.toISOString(),
    text,
    tokens,
  };
  if (loaded.empty) result.empty = true;
  return result;
}

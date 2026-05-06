/**
 * Tool: returns a page's metadata (title, description, frontmatter) and its
 * heading tree, without bodies. The model uses this to decide which
 * heading_path to read via get_page_section. Often the metadata alone
 * answers the question.
 *
 * `title` and `description` cascade through frontmatter → HTML head tags →
 * first H1 / first paragraph, so the fields are populated even when the
 * vendor ships markdown without frontmatter (e.g. n8n).
 */
import type { Registry } from "../registry.js";
import {
  loadPage,
  type LoadPageInput,
  type PageCache,
} from "../page-pipeline.js";
import type { DeadUrlSet } from "../dead-urls.js";
import { extractLastModified } from "../last-modified.js";
import { deriveTitle, deriveDescription } from "../page-derivations.js";

export type OutlineEntry = {
  heading_path: string;
  level: number;
  tokens_est: number;
  code_blocks_est: number;
};

export type GetPageOutlineResult = {
  source: string;
  url: string;
  tier: "official" | "community";
  source_type: "llms-txt" | "sitemap";
  fetched_at: string;
  /** Vendor-declared "page last updated" timestamp from frontmatter,
   *  when present (lastmod / updated / lastUpdated etc.). Surfaced for
   *  fact-check workflows that need to know when a claim was last true. */
  last_modified?: string;
  title: string;
  description: string;
  metadata: Record<string, unknown>;
  outline: OutlineEntry[];
  empty?: true;
};

export type GetPageOutlineInput = {
  slug: string;
  url: string;
  registry: Registry;
  inScope: ReadonlyArray<string>;
  cache: PageCache;
  deadUrls?: DeadUrlSet;
  health?: LoadPageInput["health"];
  fetcher?: LoadPageInput["fetcher"];
};

export async function getPageOutline(
  input: GetPageOutlineInput,
): Promise<GetPageOutlineResult> {
  const loaded = await loadPage(input);
  const entry = input.registry[input.slug]!;
  const outline: OutlineEntry[] = [];
  for (const [heading_path, section] of loaded.tree) {
    const tokens_est = section.parts.reduce((acc, p) => acc + p.tokens, 0);
    const code_blocks_est = section.parts.reduce(
      (acc, p) => acc + p.code_blocks.length,
      0,
    );
    outline.push({
      heading_path,
      level: section.level,
      tokens_est,
      code_blocks_est,
    });
  }
  const result: GetPageOutlineResult = {
    source: entry.name,
    url: loaded.url,
    tier: entry.tier,
    source_type: entry.source_type,
    fetched_at: loaded.fetchedAt.toISOString(),
    title: deriveTitle(loaded.parsed),
    description: deriveDescription(loaded.parsed),
    metadata: loaded.parsed.frontmatter,
    outline,
  };
  const lastModified = extractLastModified(loaded.parsed);
  if (lastModified) result.last_modified = lastModified;
  if (loaded.empty) result.empty = true;
  return result;
}

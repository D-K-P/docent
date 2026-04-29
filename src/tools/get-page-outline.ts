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
import type { ParsedPage } from "../page-parser.js";
import { DESCRIPTION_MAX_CHARS } from "../limits.js";

export type OutlineEntry = {
  heading_path: string;
  level: number;
  tokens_est: number;
  code_blocks_est: number;
};

export type GetPageOutlineResult = {
  source: string;
  url: string;
  title: string;
  description: string;
  metadata: Record<string, unknown>;
  fetched_at: string;
  outline: OutlineEntry[];
  empty?: true;
};

export type GetPageOutlineInput = {
  slug: string;
  url: string;
  registry: Registry;
  inScope: ReadonlyArray<string>;
  cache: PageCache;
  fetcher?: LoadPageInput["fetcher"];
};

function deriveTitle(parsed: ParsedPage): string {
  const fm = parsed.frontmatter;
  if (typeof fm.title === "string" && fm.title.trim()) return fm.title.trim();
  // The HTML parser stuffs <title> into frontmatter under the same key, so the
  // check above already covers the format=html case.
  const firstH1 = parsed.headings.find((h) => h.level === 1);
  if (firstH1) return firstH1.text;
  const firstHeading = parsed.headings[0];
  if (firstHeading) return firstHeading.text;
  return "";
}

function deriveDescription(parsed: ParsedPage): string {
  const fm = parsed.frontmatter;
  if (typeof fm.description === "string" && fm.description.trim()) {
    return fm.description.trim();
  }
  const firstHeading = parsed.headings[0];
  const region = firstHeading
    ? parsed.body.slice(firstHeading.bodyStart, firstHeading.bodyEnd)
    : parsed.body;
  const firstParagraph = region
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .find((p) => p.length > 0);
  if (!firstParagraph) return "";
  const oneLine = firstParagraph.replace(/\s+/g, " ");
  return oneLine.length > DESCRIPTION_MAX_CHARS
    ? oneLine.slice(0, DESCRIPTION_MAX_CHARS - 1) + "…"
    : oneLine;
}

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
    title: deriveTitle(loaded.parsed),
    description: deriveDescription(loaded.parsed),
    metadata: loaded.parsed.frontmatter,
    fetched_at: loaded.fetchedAt.toISOString(),
    outline,
  };
  if (loaded.empty) result.empty = true;
  return result;
}

/**
 * Tool: returns one heading_path's prelude text wrapped in <docent:doc>,
 * plus parent / prev_sibling / next_sibling / children references so the
 * model can keep narrowing without ever fetching a whole page. Long
 * sections expose 1-indexed parts; pass `part` to advance.
 */
import type { Registry } from "../registry.js";
import { spotlight } from "../spotlight.js";
import {
  loadPage,
  type LoadPageInput,
  type PageCache,
} from "../page-pipeline.js";
import type { SectionRef, CodeBlock } from "../sectioner.js";
import { ToolError } from "../tool-error.js";
import type { DeadUrlSet } from "../dead-urls.js";
import { extractLastModified } from "../last-modified.js";

export type GetPageSectionInput = {
  slug: string;
  url: string;
  heading_path: string;
  part?: number;
  registry: Registry;
  inScope: ReadonlyArray<string>;
  cache: PageCache;
  deadUrls?: DeadUrlSet;
  health?: LoadPageInput["health"];
  fetcher?: LoadPageInput["fetcher"];
};

export type GetPageSectionResult = {
  source: string;
  url: string;
  tier: "official" | "community";
  fetched_at: string;
  /** Vendor-declared "page last updated" timestamp from frontmatter,
   *  when present. Same source as on get_page_outline. */
  last_modified?: string;
  heading_path: string;
  text: string;
  tokens: number;
  code_blocks: CodeBlock[];
  part?: number;
  total_parts?: number;
  next_part?: number | null;
  parent: SectionRef | null;
  prev_sibling: SectionRef | null;
  next_sibling: SectionRef | null;
  children: SectionRef[];
};

export async function getPageSection(
  input: GetPageSectionInput,
): Promise<GetPageSectionResult> {
  const loaded = await loadPage(input);
  const entry = input.registry[input.slug]!;

  const section = loaded.tree.get(input.heading_path);
  if (!section) {
    const known = [...loaded.tree.keys()]
      .slice(0, 10)
      .map((p) => `"${p}"`)
      .join(", ");
    throw new ToolError(
      "unknown_heading_path",
      `Unknown heading_path "${input.heading_path}" for ${loaded.url}. ` +
        `Known paths include: ${known}. Call get_page_outline to see all heading paths.`,
    );
  }

  const requestedPart = input.part ?? 1;
  if (requestedPart < 1 || requestedPart > section.parts.length) {
    throw new ToolError(
      "part_out_of_range",
      `part ${requestedPart} is out of range for "${input.heading_path}" ` +
        `(this section has ${section.parts.length} part(s)). ` +
        `Call get_page_section with a part between 1 and ${section.parts.length}.`,
    );
  }
  const part = section.parts[requestedPart - 1]!;

  const wrapped = spotlight({
    source_entry: entry,
    source_url: loaded.url,
    content: part.text,
    fetchedAt: loaded.fetchedAt,
  });

  const result: GetPageSectionResult = {
    source: entry.name,
    url: loaded.url,
    tier: entry.tier,
    fetched_at: loaded.fetchedAt.toISOString(),
    heading_path: section.heading_path,
    text: wrapped,
    tokens: part.tokens,
    code_blocks: part.code_blocks,
    parent: section.parent,
    prev_sibling: section.prev_sibling,
    next_sibling: section.next_sibling,
    children: section.children,
  };
  const lastModified = extractLastModified(loaded.parsed);
  if (lastModified) result.last_modified = lastModified;
  if (section.parts.length > 1) {
    result.part = part.part;
    result.total_parts = part.total_parts;
    result.next_part = part.part < part.total_parts ? part.part + 1 : null;
  }
  return result;
}

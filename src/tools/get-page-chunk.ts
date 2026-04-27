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
import type { ChunkRef } from "../chunker.js";
import { ToolError } from "./get-api-index.js";

export type GetPageChunkInput = {
  slug: string;
  url: string;
  heading_path: string;
  part?: number;
  registry: Registry;
  inScope: ReadonlyArray<string>;
  cache: PageCache;
  fetcher?: LoadPageInput["fetcher"];
};

export type GetPageChunkResult = {
  api: string;
  url: string;
  heading_path: string;
  text: string;
  tokens: number;
  part?: number;
  total_parts?: number;
  next_part?: number | null;
  parent: ChunkRef | null;
  prev_sibling: ChunkRef | null;
  next_sibling: ChunkRef | null;
  children: ChunkRef[];
};

export async function getPageChunk(
  input: GetPageChunkInput,
): Promise<GetPageChunkResult> {
  const loaded = await loadPage(input);
  const entry = input.registry[input.slug]!;

  const chunk = loaded.tree.get(input.heading_path);
  if (!chunk) {
    const known = [...loaded.tree.keys()]
      .slice(0, 10)
      .map((p) => `"${p}"`)
      .join(", ");
    throw new ToolError(
      `Unknown heading_path "${input.heading_path}" for ${loaded.url}. ` +
        `Known paths include: ${known}. Call get_page_outline to see all heading paths.`,
    );
  }

  const requestedPart = input.part ?? 1;
  if (requestedPart < 1 || requestedPart > chunk.parts.length) {
    throw new ToolError(
      `part ${requestedPart} is out of range for "${input.heading_path}" ` +
        `(this section has ${chunk.parts.length} part(s)).`,
    );
  }
  const part = chunk.parts[requestedPart - 1]!;

  const wrapped = spotlight({
    api: entry,
    source: loaded.url,
    content: part.text,
    fetchedAt: loaded.fetchedAt,
  });

  const result: GetPageChunkResult = {
    api: entry.name,
    url: loaded.url,
    heading_path: chunk.heading_path,
    text: wrapped,
    tokens: part.tokens,
    parent: chunk.parent,
    prev_sibling: chunk.prev_sibling,
    next_sibling: chunk.next_sibling,
    children: chunk.children,
  };
  if (chunk.parts.length > 1) {
    result.part = part.part;
    result.total_parts = part.total_parts;
    result.next_part = part.part < part.total_parts ? part.part + 1 : null;
  }
  return result;
}

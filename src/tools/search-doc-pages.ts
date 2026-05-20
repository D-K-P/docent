/**
 * Tool: finds pages within one doc source. Each page is scored by how many
 * query tokens appear in its title, category, description, or URL path;
 * results are returned ranked best-first. Optional `category` narrows the
 * search to a single top-level llms.txt section.
 *
 * The URL is in the haystack on purpose: many vendors ship llms.txt with
 * bare `- [Title](URL)` lines (no descriptions), and the URL path carries
 * semantic structure the title doesn't.
 */
import type { Registry } from "../registry.js";
import type { IndexEntry } from "../parser.js";
import {
  loadIndex,
  type IndexCache,
  type LoadIndexInput,
} from "../index-pipeline.js";
import { ToolError } from "../tool-error.js";
import { MAX_SEARCH_RESULTS } from "../limits.js";

export type SearchDocPagesInput = {
  slug: string;
  registry: Registry;
  inScope: ReadonlyArray<string>;
  cache: IndexCache;
  query?: string;
  category?: string;
  fetcher?: LoadIndexInput["fetcher"];
};

export type SearchDocPagesResult = {
  source: string;
  source_url: string;
  total_pages: number;
  filter: { query?: string; category?: string };
  pages: IndexEntry[];
  truncated?: true;
};

function scoreEntry(
  entry: IndexEntry,
  tokens: ReadonlyArray<string>,
): number {
  const haystack =
    `${entry.section} ${entry.title} ${entry.description} ${entry.url}`.toLowerCase();
  let score = 0;
  for (const t of tokens) {
    if (haystack.includes(t)) score++;
  }
  return score;
}

export async function searchDocPages(
  input: SearchDocPagesInput,
): Promise<SearchDocPagesResult> {
  if (!input.query && !input.category) {
    throw new ToolError(
      "missing_query_or_category",
      "search_doc_pages needs at least one of `query` or `category`. " +
        "Call get_doc_index for a category overview, then come back here with the keywords or category you want to search.",
    );
  }

  const loaded = await loadIndex(input);
  const entry = input.registry[input.slug]!;

  let resolvedCategory: string | undefined;
  if (input.category) {
    const seen = new Set<string>();
    for (const e of loaded.parsed.entries) seen.add(e.section);
    const known = [...seen].find(
      (n) => n.toLowerCase() === input.category!.toLowerCase(),
    );
    if (!known) {
      const sample = [...seen]
        .slice(0, 10)
        .map((n) => `"${n}"`)
        .join(", ");
      throw new ToolError(
        "unknown_category",
        `Unknown category "${input.category}" for ${entry.name}. ` +
          `Known categories include: ${sample}${seen.size > 10 ? ", …" : ""}. ` +
          `Call get_doc_index to see the full list, then retry with a category from there.`,
      );
    }
    resolvedCategory = known;
  }

  let filtered: IndexEntry[] = loaded.parsed.entries;
  if (resolvedCategory) {
    filtered = filtered.filter((e) => e.section === resolvedCategory);
  }

  if (input.query) {
    const tokens = input.query.toLowerCase().split(/\s+/).filter(Boolean);
    if (tokens.length > 0) {
      const scored = filtered
        .map((entry) => ({ entry, score: scoreEntry(entry, tokens) }))
        .filter((s) => s.score > 0);
      // Stable sort: higher score first; ties keep original index order.
      scored.sort((a, b) => b.score - a.score);
      // Score floor: drop entries scoring less than half the best score.
      // For a 4-token query whose best match scores 4, anything <2 is noise.
      // For a 1-token query (best=1), the floor stays at 1 — no over-pruning.
      const bestScore = scored[0]?.score ?? 0;
      const floor = Math.max(1, Math.ceil(bestScore / 2));
      filtered = scored.filter((s) => s.score >= floor).map((s) => s.entry);
    }
  }

  const truncated = filtered.length > MAX_SEARCH_RESULTS;
  const pages = truncated ? filtered.slice(0, MAX_SEARCH_RESULTS) : filtered;

  const result: SearchDocPagesResult = {
    source: entry.name,
    source_url: loaded.source,
    total_pages: loaded.parsed.entries.length,
    filter: {
      ...(resolvedCategory ? { category: resolvedCategory } : {}),
      ...(input.query ? { query: input.query } : {}),
    },
    pages,
  };
  if (truncated) result.truncated = true;
  return result;
}

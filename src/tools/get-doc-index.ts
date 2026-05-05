/**
 * Tool: returns a structural overview of one doc source — its title,
 * summary, total page count, and the categories (top-level llms.txt
 * sections) with the number of pages in each. No page-level entries; pass
 * to search_doc_pages when you need the actual URLs.
 */
import type { Registry } from "../registry.js";
import type { IndexEntry } from "../parser.js";
import {
  loadIndex,
  type IndexCache,
  type LoadIndexInput,
} from "../index-pipeline.js";

export type CategorySummary = {
  name: string;
  count: number;
};

export type GetDocIndexResult = {
  source: string;
  source_url: string;
  tier: "official" | "community";
  source_type: "llms-txt" | "sitemap";
  fetched_at: string;
  title: string;
  summary: string;
  total_pages: number;
  categories: CategorySummary[];
};

export type GetDocIndexInput = {
  slug: string;
  registry: Registry;
  inScope: ReadonlyArray<string>;
  cache: IndexCache;
  health?: LoadIndexInput["health"];
  fetcher?: LoadIndexInput["fetcher"];
};

function summarizeCategories(
  entries: ReadonlyArray<IndexEntry>,
): CategorySummary[] {
  const order: string[] = [];
  const counts = new Map<string, number>();
  for (const e of entries) {
    if (!counts.has(e.section)) {
      order.push(e.section);
      counts.set(e.section, 0);
    }
    counts.set(e.section, counts.get(e.section)! + 1);
  }
  return order.map((name) => ({ name, count: counts.get(name)! }));
}

export async function getDocIndex(
  input: GetDocIndexInput,
): Promise<GetDocIndexResult> {
  const loaded = await loadIndex(input);
  const entry = input.registry[input.slug]!;
  return {
    source: entry.name,
    source_url: loaded.source,
    tier: entry.tier,
    source_type: entry.source_type,
    fetched_at: loaded.fetchedAt.toISOString(),
    title: loaded.parsed.title,
    summary: loaded.parsed.summary,
    total_pages: loaded.parsed.entries.length,
    categories: summarizeCategories(loaded.parsed.entries),
  };
}

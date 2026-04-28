/**
 * Tool: finds pages within a sitemap-backed source. Each entry is scored
 * by how many query tokens appear in its synthesised title or URL path;
 * results are returned ranked best-first.
 *
 * Returns paths instead of full URLs to save tokens. The response carries
 * `base_url` once at the top so the model can reconstruct full URLs when
 * needed; downstream tools accept either form.
 */
import type { Registry } from "../registry.js";
import {
  loadSitemap,
  type SitemapCache,
  type LoadSitemapInput,
} from "../sitemap-pipeline.js";
import type { SitemapUrlEntry } from "../sitemap-parser.js";
import { ToolError } from "../tool-error.js";

const MAX_RESULTS = 100;

export type SearchSitePagesInput = {
  slug: string;
  registry: Registry;
  inScope: ReadonlyArray<string>;
  cache: SitemapCache;
  query?: string;
  fetcher?: LoadSitemapInput["fetcher"];
};

export type SitePage = {
  path: string;
  title: string;
  last_modified?: string;
};

export type SearchSitePagesResult = {
  source: string;
  source_url: string;
  base_url: string;
  total_pages: number;
  filter: { query: string };
  pages: SitePage[];
  truncated?: true;
};

function synthesiseTitle(path: string): string {
  const segments = path.split("/").filter(Boolean);
  const last = segments[segments.length - 1] ?? "";
  if (!last) return "";
  return last.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function pathFromLoc(loc: string, baseUrl: string): string {
  if (loc.startsWith(baseUrl)) {
    return loc.slice(baseUrl.length) || "/";
  }
  try {
    return new URL(loc).pathname;
  } catch {
    return loc;
  }
}

function scoreEntry(
  _entry: SitemapUrlEntry,
  path: string,
  title: string,
  tokens: ReadonlyArray<string>,
): number {
  const haystack = `${path} ${title}`.toLowerCase();
  let score = 0;
  for (const t of tokens) {
    if (haystack.includes(t)) score++;
  }
  return score;
}

export async function searchSitePages(
  input: SearchSitePagesInput,
): Promise<SearchSitePagesResult> {
  if (!input.query) {
    throw new ToolError(
      "search_site_pages needs a `query`. Pass keywords from the user's question.",
    );
  }

  const loaded = await loadSitemap(input);
  const entry = input.registry[input.slug]!;
  const tokens = input.query.toLowerCase().split(/\s+/).filter(Boolean);

  const scored = loaded.urls
    .map((u) => {
      const path = pathFromLoc(u.loc, loaded.base_url);
      const title = synthesiseTitle(path);
      const score = scoreEntry(u, path, title, tokens);
      return { entry: u, path, title, score };
    })
    .filter((s) => s.score > 0);

  scored.sort((a, b) => b.score - a.score);

  const truncated = scored.length > MAX_RESULTS;
  const limited = truncated ? scored.slice(0, MAX_RESULTS) : scored;

  const pages: SitePage[] = limited.map((s) => {
    const page: SitePage = { path: s.path, title: s.title };
    if (s.entry.lastmod) page.last_modified = s.entry.lastmod;
    return page;
  });

  const result: SearchSitePagesResult = {
    source: entry.name,
    source_url: loaded.source_url,
    base_url: loaded.base_url,
    total_pages: loaded.urls.length,
    filter: { query: input.query },
    pages,
  };
  if (truncated) result.truncated = true;
  return result;
}

/**
 * Sitemap-level pipeline: fetch sitemap.xml → injection scan → parse →
 * recurse on <sitemapindex> children → filter by approved_domains and
 * path_include / path_exclude rules → cache. Used by search_site_pages
 * so trust gates and caching match the index-pipeline shape.
 *
 * Recursion is single-level by design: a <sitemapindex> may point at
 * <urlset> children, but a <sitemapindex> pointing at another
 * <sitemapindex> is intentionally ignored to bound the fetch fan-out.
 */
import type { Registry } from "./registry.js";
import { checkDomain } from "./domain-check.js";
import {
  fetchText as defaultFetchText,
  FetchError,
  type Fetcher,
} from "./fetcher.js";
import { scanForInjection } from "./injection-scan.js";
import { parseSitemap, type SitemapUrlEntry } from "./sitemap-parser.js";
import { ToolError } from "./tool-error.js";

export type LoadedSitemap = {
  slug: string;
  source_url: string;
  base_url: string;
  urls: SitemapUrlEntry[];
  fetchedAt: Date;
};

export type SitemapCache = Map<string, LoadedSitemap>;

export type LoadSitemapInput = {
  slug: string;
  registry: Registry;
  inScope: ReadonlyArray<string>;
  cache: SitemapCache;
  fetcher?: Fetcher;
};

function deriveBaseUrl(approved: ReadonlyArray<string>): string {
  return `https://${approved[0]}`;
}

function passesPathFilters(
  url: string,
  include: string[] | undefined,
  exclude: string[] | undefined,
): boolean {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return false;
  }
  if (include && include.length > 0 && !include.some((p) => path.startsWith(p))) {
    return false;
  }
  if (exclude && exclude.some((p) => path.startsWith(p))) {
    return false;
  }
  return true;
}

async function fetchAndScan(url: string, fetcher: Fetcher): Promise<string> {
  let raw: string;
  try {
    raw = await fetcher(url);
  } catch (err) {
    const msg = err instanceof FetchError ? err.message : (err as Error).message;
    throw new ToolError(`Could not fetch ${url}: ${msg}`);
  }
  const scan = scanForInjection(raw);
  if (scan.hit) {
    const names = scan.matches.map((m) => m.pattern).join(", ");
    throw new ToolError(
      `Refusing to return ${url} — injection patterns detected (${names}).`,
    );
  }
  return raw;
}

export async function loadSitemap({
  slug,
  registry,
  inScope,
  cache,
  fetcher = defaultFetchText,
}: LoadSitemapInput): Promise<LoadedSitemap> {
  if (!inScope.includes(slug)) {
    throw new ToolError(
      `Source "${slug}" is not in scope. Call list_docs to see available sources.`,
    );
  }
  const entry = registry[slug];
  if (!entry) {
    throw new ToolError(`Unknown source slug: "${slug}".`);
  }
  const sitemapUrl = entry.sitemap_url;
  if (!sitemapUrl) {
    throw new ToolError(
      `Source "${slug}" has no sitemap_url registered. Use search_doc_pages instead, or call list_docs to see which sources support sitemap.`,
    );
  }

  const cached = cache.get(slug);
  if (cached) return cached;

  const raw = await fetchAndScan(sitemapUrl, fetcher);
  const parsed = parseSitemap(raw);

  let entries: SitemapUrlEntry[] = [];
  if (parsed.kind === "urlset") {
    entries = parsed.urls;
  } else {
    for (const child of parsed.urls) {
      const domainOk = checkDomain(child.loc, entry.approved_domains);
      if (!domainOk.ok) continue;
      const childRaw = await fetchAndScan(domainOk.url.toString(), fetcher);
      const childParsed = parseSitemap(childRaw);
      if (childParsed.kind === "urlset") {
        entries.push(...childParsed.urls);
      }
    }
  }

  const filtered = entries.filter((u) => {
    const domainOk = checkDomain(u.loc, entry.approved_domains);
    if (!domainOk.ok) return false;
    return passesPathFilters(u.loc, entry.path_include, entry.path_exclude);
  });

  const loaded: LoadedSitemap = {
    slug,
    source_url: sitemapUrl,
    base_url: deriveBaseUrl(entry.approved_domains),
    urls: filtered,
    fetchedAt: new Date(),
  };
  cache.set(slug, loaded);
  return loaded;
}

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
import { findSubstrate, type Registry, type ApprovedDomain } from "./registry.js";
import { checkDomain } from "./domain-check.js";
import type { Fetcher } from "./fetcher.js";
import { parseSitemap, type SitemapUrlEntry } from "./sitemap-parser.js";
import { fetchAndScan, makeAllowlistFetcher, resolveSource } from "./pipeline-helpers.js";
import { ToolError } from "./tool-error.js";
import { LruCache, type CacheLike } from "./lru.js";
import { CACHE_CAPACITY } from "./limits.js";
import type { SourceHealth } from "./source-health.js";

export type LoadedSitemap = {
  slug: string;
  source_url: string;
  base_url: string;
  urls: SitemapUrlEntry[];
  fetchedAt: Date;
};

export type SitemapCache = CacheLike<string, LoadedSitemap>;
export const createSitemapCache = (): SitemapCache =>
  new LruCache<string, LoadedSitemap>(CACHE_CAPACITY);

export type LoadSitemapInput = {
  slug: string;
  registry: Registry;
  inScope: ReadonlyArray<string>;
  cache: SitemapCache;
  health?: SourceHealth;
  fetcher?: Fetcher;
};

/**
 * Sitemap URLs are relative to a base; we derive that from the first
 * `approved_domains` entry. Path-scoped entries are skipped (they aren't
 * the canonical docs host) — we want the host-only entry, which is the
 * convention for the source's primary docs domain.
 */
function deriveBaseUrl(approved: ReadonlyArray<ApprovedDomain>): string {
  const firstHostOnly = approved.find((d): d is string => typeof d === "string");
  const host = firstHostOnly ?? (approved[0] as { host: string }).host;
  return `https://${host}`;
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

export async function loadSitemap({
  slug,
  registry,
  inScope,
  cache,
  health,
  fetcher,
}: LoadSitemapInput): Promise<LoadedSitemap> {
  const { entry } = resolveSource(slug, registry, inScope);
  const sitemapSubstrate = findSubstrate(entry, "sitemap");
  if (!sitemapSubstrate) {
    throw new ToolError(
      "no_sitemap_url",
      `Source "${slug}" has no sitemap substrate. Call list_docs to see which sources support sitemap.`,
    );
  }
  const sitemapUrl = sitemapSubstrate.url;

  const cached = cache.get(slug);
  if (cached) return cached;

  const effectiveFetcher = fetcher ?? makeAllowlistFetcher(entry.approved_domains);
  const raw = await fetchAndScan(sitemapUrl, effectiveFetcher, {
    kind: "index",
    slug,
    health,
  });
  const parsed = parseSitemap(raw);

  let entries: SitemapUrlEntry[] = [];
  if (parsed.kind === "urlset") {
    entries = parsed.urls;
  } else {
    // Fan out to child sitemaps in parallel; stay one level only so we
    // can't get DDoS'd by a recursive sitemapindex.
    const eligible = parsed.urls.filter(
      (child) => checkDomain(child.loc, entry.approved_domains).ok,
    );
    const childResults = await Promise.all(
      eligible.map(async (child) => {
        const domainOk = checkDomain(child.loc, entry.approved_domains);
        if (!domainOk.ok) return null;
        const childRaw = await fetchAndScan(domainOk.url.toString(), effectiveFetcher, {
          kind: "index",
          slug,
          health,
        });
        const childParsed = parseSitemap(childRaw);
        return childParsed.kind === "urlset" ? childParsed.urls : null;
      }),
    );
    for (const urls of childResults) {
      if (urls) entries.push(...urls);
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

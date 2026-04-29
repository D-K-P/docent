/**
 * Parses an XML sitemap (https://www.sitemaps.org/protocol.html).
 *
 * Handles two formats: <urlset> (flat list of pages) and <sitemapindex>
 * (index of child sitemaps). Returns a discriminated union so the caller
 * knows whether to recurse. Pure; no I/O.
 *
 * Regex-based on purpose. Sitemap XML is a simple, flat schema with no
 * nested element ambiguity; pulling in a full XML parser would add a
 * dependency for two element types and three attributes.
 */

export type SitemapUrlEntry = {
  loc: string;
  lastmod?: string;
};

export type ParsedSitemap =
  | { kind: "urlset"; urls: SitemapUrlEntry[] }
  | { kind: "sitemapindex"; urls: SitemapUrlEntry[] };

const URL_BLOCK_RE = /<url\b[^>]*>([\s\S]*?)<\/url>/gi;
const SITEMAP_BLOCK_RE = /<sitemap\b[^>]*>([\s\S]*?)<\/sitemap>/gi;
const LOC_RE = /<loc\b[^>]*>\s*([\s\S]*?)\s*<\/loc>/i;
const LASTMOD_RE = /<lastmod\b[^>]*>\s*([\s\S]*?)\s*<\/lastmod>/i;
const SITEMAPINDEX_OPEN_RE = /<sitemapindex\b/i;

function decodeXmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function extractEntries(input: string, blockRe: RegExp): SitemapUrlEntry[] {
  const out: SitemapUrlEntry[] = [];
  blockRe.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = blockRe.exec(input)) !== null) {
    const block = match[1] ?? "";
    const locMatch = block.match(LOC_RE);
    if (!locMatch || !locMatch[1]) continue;
    const loc = decodeXmlEntities(locMatch[1].trim());
    const lastmodMatch = block.match(LASTMOD_RE);
    const entry: SitemapUrlEntry = { loc };
    if (lastmodMatch && lastmodMatch[1]) {
      entry.lastmod = lastmodMatch[1].trim();
    }
    out.push(entry);
  }
  return out;
}

export function parseSitemap(xml: string): ParsedSitemap {
  if (SITEMAPINDEX_OPEN_RE.test(xml)) {
    return { kind: "sitemapindex", urls: extractEntries(xml, SITEMAP_BLOCK_RE) };
  }
  return { kind: "urlset", urls: extractEntries(xml, URL_BLOCK_RE) };
}

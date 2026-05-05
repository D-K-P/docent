/**
 * Derives a search query from a docs URL path. Used by the fetch_failed
 * recovery flow: when a vendor's llms.txt advertises a stale URL, we
 * synthesize a query from the URL path so suggested_recovery can ship a
 * pre-filled search_doc_pages call.
 */

/**
 * Path segments that are docs-structure noise rather than topic terms.
 * Filtered out so `/docs/api/reference/foo` yields just "foo", not a
 * four-word query that buries the only topical token.
 *
 * Conservative on purpose — terms like "guides", "tutorials", "v1", or
 * "concepts" ARE often the topical anchor of a path, so they stay. The
 * list below is only structural-navigation cruft that appears in nearly
 * every vendor's URL hierarchy.
 */
const PATH_NOISE = new Set([
  "doc",
  "docs",
  "index",
  "index.md",
  "api",
  "reference",
]);

/**
 * Same code-shaped delimiters search_doc_pages tokenises on, plus the
 * URL path separator. Keeping the two split rules aligned means a query
 * derived here scores well in the search index.
 */
const PATH_SEPARATORS = /[\s._\-/]+/;

export function queryFromUrlPath(url: string): string {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return "";
  }
  return path
    .toLowerCase()
    .split(PATH_SEPARATORS)
    .filter((t) => t.length > 1 && !PATH_NOISE.has(t))
    .join(" ")
    .trim();
}

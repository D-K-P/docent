/**
 * Tunable limits shared across tools. Single source of truth for caps so
 * we don't drift between search_doc_pages and search_site_pages.
 */

/** Max ranked results returned by either search tool. */
export const MAX_SEARCH_RESULTS = 15;

/** Max entries in any per-session cache (parsed indexes, sitemaps, pages). */
export const CACHE_CAPACITY = 200;

/**
 * Per-section text budget for chunk parts, in characters. ~800 tokens at
 * the conventional 4-chars-per-token English heuristic; actual ratio is
 * closer to 3.5–4.0 depending on language and code density. Treated as a
 * soft target, not a hard token guarantee.
 */
export const PART_CHAR_BUDGET = 3200;

/**
 * Pages with stripped body shorter than this many chars are flagged
 * empty (likely a nav stub or redirect target).
 */
export const EMPTY_BODY_THRESHOLD = 200;

/**
 * Description fallback caps when no frontmatter / meta description is
 * present and we synthesise from the first paragraph.
 */
export const DESCRIPTION_MAX_CHARS = 200;

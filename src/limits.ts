/**
 * Tunable limits shared across tools. Single source of truth for caps so
 * we don't drift between search_pages' substrate lanes (llms-txt, sitemap).
 */

/** Max ranked results returned by search_pages. */
export const MAX_SEARCH_RESULTS = 15;

/**
 * Tighter cap applied only when the top result clearly dominates
 * (its score is at least DOMINANCE_RATIO times the next-best score).
 * Saves tokens on focused queries without dropping matches in
 * ambiguous cases — when scores cluster, we keep the wider cap.
 */
export const FOCUSED_SEARCH_RESULTS = 5;
export const DOMINANCE_RATIO = 2;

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

/**
 * Hard cap on tokens returned by get_page_full. Above this, the tool
 * refuses with a structured error pointing the assistant at outline +
 * section navigation, so an oversized fallback never silently dumps a
 * 25k+ token wall of text into the conversation.
 */
export const MAX_FULL_PAGE_TOKENS = 25_000;

/**
 * Conservative chars-per-token ratio used everywhere we estimate token
 * cost from raw text. English averages ~3.5–4.0 chars/token; we round
 * up so the estimate skews high — better to budget for slightly more
 * than to under-report and surprise the caller.
 */
const CHARS_PER_TOKEN = 4;

export const estimateTokens = (text: string): number =>
  Math.ceil(text.length / CHARS_PER_TOKEN);

/**
 * One-sentence imperative hint surfaced on every search response so the
 * assistant lands on outline-first navigation rather than reaching for
 * get_page_full. Short on purpose: hints longer than a sentence read as
 * documentation and get ignored.
 */
export const SEARCH_NEXT_STEP =
  "Call get_page_outline on a result before fetching content; reach for get_page_full only when you genuinely need the whole page.";

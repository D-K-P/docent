/**
 * Synthesise display strings (title, description) from a parsed page.
 * Both cascade through frontmatter → HTML head tags → first H1 / first
 * paragraph, so the fields are populated even when the vendor ships
 * markdown without explicit frontmatter (e.g. n8n).
 *
 * Pure; no I/O. Used by get_page_outline and by search_pages's lazy
 * cache enrichment to surface a one-line excerpt when the page is
 * already in the per-session cache.
 */
import type { ParsedPage } from "./page-parser.js";
import { DESCRIPTION_MAX_CHARS } from "./limits.js";

export function deriveTitle(parsed: ParsedPage): string {
  const fm = parsed.frontmatter;
  if (typeof fm.title === "string" && fm.title.trim()) return fm.title.trim();
  // The HTML parser stuffs <title> into frontmatter under the same key,
  // so the check above already covers the format=html case.
  const firstH1 = parsed.headings.find((h) => h.level === 1);
  if (firstH1) return firstH1.text;
  const firstHeading = parsed.headings[0];
  if (firstHeading) return firstHeading.text;
  return "";
}

export function deriveDescription(parsed: ParsedPage): string {
  const fm = parsed.frontmatter;
  if (typeof fm.description === "string" && fm.description.trim()) {
    return fm.description.trim();
  }
  const firstHeading = parsed.headings[0];
  const region = firstHeading
    ? parsed.body.slice(firstHeading.bodyStart, firstHeading.bodyEnd)
    : parsed.body;
  const firstParagraph = region
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .find((p) => p.length > 0);
  if (!firstParagraph) return "";
  const oneLine = firstParagraph.replace(/\s+/g, " ");
  return oneLine.length > DESCRIPTION_MAX_CHARS
    ? oneLine.slice(0, DESCRIPTION_MAX_CHARS - 1) + "…"
    : oneLine;
}

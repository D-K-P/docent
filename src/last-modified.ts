/**
 * Pulls a `last_modified` timestamp out of a parsed page's frontmatter
 * if any of the conventional keys are present. Surfaced on outline and
 * section responses so the fact-check workflow can answer "when was
 * this last true?" — which is half the job; finding the claim is the
 * other half.
 *
 * Conservative: only accepts strings that parse as a valid Date. The
 * raw frontmatter value is returned (we don't reformat) so the caller
 * sees whatever shape the vendor ships, but we don't lie about a value
 * that isn't actually a date.
 */
import type { ParsedPage } from "./page-parser.js";

const KEYS = [
  "lastmod",
  "last_modified",
  "lastModified",
  "updated",
  "updatedAt",
  "lastUpdated",
] as const;

export function extractLastModified(parsed: ParsedPage): string | undefined {
  const fm = parsed.frontmatter;
  for (const key of KEYS) {
    const value = fm[key];
    if (typeof value !== "string" || value.trim() === "") continue;
    if (Number.isNaN(Date.parse(value))) continue;
    return value.trim();
  }
  return undefined;
}

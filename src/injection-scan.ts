/**
 * Runs every pattern in `INJECTION_PATTERNS` against a content blob and
 * returns each distinct match (one per pattern) with a surrounding sample for
 * logging.
 *
 * Pure; no I/O. Used by `get_api_page` (refuse + log) and the registry
 * validator script (fail + auto-issue).
 */
import { INJECTION_PATTERNS } from "./injection-patterns.js";

export type InjectionHit = {
  pattern: string;
  sample: string;
  index: number;
};

export type InjectionScanResult =
  | { hit: false }
  | { hit: true; matches: InjectionHit[] };

const SAMPLE_RADIUS = 60;

function snippet(input: string, index: number, length: number): string {
  const start = Math.max(0, index - SAMPLE_RADIUS);
  const end = Math.min(input.length, index + length + SAMPLE_RADIUS);
  return input
    .slice(start, end)
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Run all injection patterns against `content`. Returns every distinct match
 * (one per pattern) so the caller can log a list, not just the first hit.
 */
export function scanForInjection(content: string): InjectionScanResult {
  const matches: InjectionHit[] = [];

  for (const { name, re } of INJECTION_PATTERNS) {
    const m = re.exec(content);
    if (m && m.index !== undefined) {
      matches.push({
        pattern: name,
        sample: snippet(content, m.index, m[0].length),
        index: m.index,
      });
    }
  }

  if (matches.length === 0) return { hit: false };
  return { hit: true, matches };
}

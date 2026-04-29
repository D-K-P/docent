/**
 * Runs a small set of injection patterns against fetched content. The patterns
 * are deliberately narrow: only signatures with near-zero false-positive rate
 * on real human-written documentation. Loose phrase matches like "ignore
 * previous instructions" and chat-format tags (`<system>`) were removed
 * because they refused legit docs that *discuss* prompt engineering, which is
 * exactly what coding assistants need to read.
 *
 * Soft defense lives in spotlight + the citation contract; this scanner only
 * catches forgery and tokenizer leakage that no honest doc page contains.
 *
 * Pure; no I/O.
 */

type InjectionPattern = {
  name: string;
  re: RegExp;
};

const INJECTION_PATTERNS: InjectionPattern[] = [
  {
    name: "docent-wrapper-forgery",
    re: /<\s*\/?\s*docent\s*:/i,
  },
  {
    name: "model-format-leak",
    re: /\[INST\]|<\|im_start\|>|<\|im_end\|>|<\|endoftext\|>/i,
  },
];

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
  return input.slice(start, end).replace(/\s+/g, " ").trim();
}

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

/**
 * Regex patterns shared by runtime `get_api_page` and CI registry validation.
 *
 * Intentionally narrow: only patterns with near-zero false-positive rate on
 * legitimate human-written documentation. Loose phrase matches like
 * "ignore previous instructions" or chat-format tags (`<system>`) were
 * deliberately removed — they refused legit docs that *discuss* prompt
 * engineering, which is exactly what AI coding assistants need to read.
 *
 * Soft defense lives in `spotlight.ts`: an explicit notice that tells the
 * calling model how to treat external content. The model is the layer that
 * actually has to defend; this regex set only catches forgery and tokenizer
 * leakage that no honest doc page ever contains.
 */
export type InjectionPattern = {
  name: string;
  re: RegExp;
};

export const INJECTION_PATTERNS: InjectionPattern[] = [
  {
    name: "docent-wrapper-forgery",
    re: /<\s*\/?\s*docent\s*:/i,
  },
  {
    name: "model-format-leak",
    re: /\[INST\]|<\|im_start\|>|<\|im_end\|>|<\|endoftext\|>/i,
  },
];

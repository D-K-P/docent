/**
 * Tool: fetches a single docs page after enforcing the URL allowlist, scans
 * the response, and wraps clean content in Spotlighting.
 *
 * Order matters: domain check first (cheapest, hardest boundary), then fetch,
 * then injection scan, then wrap. Any failure surfaces as a `ToolError` with
 * a caller-actionable message; refused URLs are also logged to stderr.
 *
 * Pages whose stripped body is below `EMPTY_THRESHOLD` are wrapped with
 * `empty="true"` and a hint instead of a silently-empty body, so the model
 * stops guessing and picks a different URL from the index.
 */
import type { Registry } from "../registry.js";
import { checkDomain } from "../domain-check.js";
import { fetchText as defaultFetchText, FetchError } from "../fetcher.js";
import { scanForInjection } from "../injection-scan.js";
import { spotlight } from "../spotlight.js";
import { ToolError, type Fetcher } from "./get-api-index.js";

export type GetApiPageInput = {
  slug: string;
  url: string;
  registry: Registry;
  inScope: ReadonlyArray<string>;
  fetcher?: Fetcher;
};

export type GetApiPageResult = {
  api: string;
  source: string;
  body: string;
  empty?: true;
};

const EMPTY_THRESHOLD = 200;
const EMPTY_HINT =
  "(This page returned no readable content — likely a navigation stub, a redirect target, or a section index. Pick a different URL from get_api_index.)";

export async function getApiPage({
  slug,
  url,
  registry,
  inScope,
  fetcher = defaultFetchText,
}: GetApiPageInput): Promise<GetApiPageResult> {
  if (!inScope.includes(slug)) {
    throw new ToolError(
      `API "${slug}" is not in scope. Call list_apis to see available APIs.`,
    );
  }
  const entry = registry[slug];
  if (!entry) {
    throw new ToolError(`Unknown API slug: "${slug}".`);
  }

  const check = checkDomain(url, entry.approved_domains);
  if (!check.ok) {
    throw new ToolError(
      `Refusing to fetch ${url}: ${check.reason}. ` +
        `Only URLs on approved_domains for "${slug}" are allowed.`,
    );
  }

  let raw: string;
  try {
    raw = await fetcher(check.url.toString());
  } catch (err) {
    const msg = err instanceof FetchError ? err.message : (err as Error).message;
    throw new ToolError(`Could not fetch ${url}: ${msg}`);
  }

  const scan = scanForInjection(raw);
  if (scan.hit) {
    const names = scan.matches.map((m) => m.pattern).join(", ");
    const samples = scan.matches
      .slice(0, 3)
      .map((m) => `[${m.pattern}] ${m.sample}`)
      .join(" | ");
    process.stderr.write(
      `[docent] injection refused: ${url} — ${names} :: ${samples}\n`,
    );
    throw new ToolError(
      `Refusing to return ${url} — injection patterns detected (${names}). ` +
        `The vendor doc page may have been compromised; report to the docent registry tracker.`,
    );
  }

  const stripped = raw.trim();
  if (stripped.length < EMPTY_THRESHOLD) {
    const body = spotlight({
      api: entry,
      source: check.url.toString(),
      content: EMPTY_HINT,
      empty: true,
    });
    return {
      api: entry.name,
      source: check.url.toString(),
      body,
      empty: true,
    };
  }

  const body = spotlight({
    api: entry,
    source: check.url.toString(),
    content: raw,
  });

  return {
    api: entry.name,
    source: check.url.toString(),
    body,
  };
}

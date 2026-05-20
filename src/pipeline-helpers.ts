/**
 * Shared pipeline plumbing used by index-pipeline, sitemap-pipeline, and
 * page-pipeline. Each public tool's pipeline is otherwise just "fetch +
 * scan + parse + cache"; pulling the trust gates here keeps a single
 * place to read.
 */
import type { ApprovedDomain, Registry, RegistryEntry } from "./registry.js";
import { fetchText, FetchError, type Fetcher } from "./fetcher.js";
import { checkDomain } from "./domain-check.js";
import { scanForInjection } from "./injection-scan.js";
import { ToolError, type SuggestedRecovery } from "./tool-error.js";
import type { DeadUrlSet } from "./dead-urls.js";
import type { SourceHealth } from "./source-health.js";
import { queryFromUrlPath } from "./url-derivation.js";

/**
 * Wraps the default fetcher with an entry-scoped redirect allowlist so
 * 3xx hops are revalidated against the same `approved_domains` the
 * initial URL was checked against. Defeats SSRF via a vendor open-redirect
 * or 302 to internal infra.
 */
export function makeAllowlistFetcher(
  approved: ReadonlyArray<ApprovedDomain>,
): Fetcher {
  return (url: string) =>
    fetchText(url, {
      checkRedirect: (next) => {
        const r = checkDomain(next, approved);
        return r.ok ? { ok: true } : { ok: false, reason: r.reason };
      },
    });
}

export type ResolvedSource = { entry: RegistryEntry };

/**
 * Validates that `slug` is in the project's scope and returns its registry
 * entry. Throws ToolError(out_of_scope) or ToolError(unknown_slug) otherwise.
 */
export function resolveSource(
  slug: string,
  registry: Registry,
  inScope: ReadonlyArray<string>,
): ResolvedSource {
  if (!inScope.includes(slug)) {
    throw new ToolError(
      "out_of_scope",
      `Source "${slug}" is not in scope. Call list_docs to see available sources.`,
    );
  }
  const entry = registry[slug];
  if (!entry) {
    throw new ToolError(
      "unknown_slug",
      `Unknown source slug: "${slug}". Call list_docs to see registered sources.`,
    );
  }
  return { entry };
}

/**
 * `kind` shapes the error hint when a fetch fails:
 *   - `page`  — 404 means the vendor's llms.txt advertised a stale URL,
 *               so we point the assistant at search_pages.
 *   - `index` — 404 means the registered llms.txt / sitemap URL itself
 *               is gone; that's a registry-level issue.
 *
 * `slug` and `deadUrls` are only consulted on `page` 404s — the slug
 * lets us emit a pre-filled suggested_recovery, and the dead-URL memo
 * stops the assistant looping back to the same stale URL.
 */
export type FetchAndScanOptions = {
  kind?: "page" | "index";
  slug?: string;
  deadUrls?: DeadUrlSet;
  /**
   * Per-session source health tracker. When a slug accumulates too many
   * countable failures (5xx, timeout, network error), subsequent fetches
   * for that slug short-circuit with a vendor_unreachable error instead
   * of waiting on another timeout.
   */
  health?: SourceHealth;
};

/**
 * Fetches a URL, runs the injection scan, returns the body. All callable
 * pipelines route through here so trust gates fire in identical order.
 * On failure throws ToolError(fetch_failed) or ToolError(injection_detected).
 */
export async function fetchAndScan(
  url: string,
  fetcher: Fetcher,
  { kind = "page", slug, deadUrls, health }: FetchAndScanOptions = {},
): Promise<string> {
  if (slug && health?.isUnreachable(slug)) {
    throw new ToolError(
      "vendor_unreachable",
      `Source "${slug}" is marked unreachable for this session after repeated failures. ` +
        `Try a different source from list_docs, or tell the user the vendor's docs appear to be unreachable right now.`,
    );
  }

  let raw: string;
  try {
    raw = await fetcher(url);
  } catch (err) {
    if (slug && health && isCountableFailure(err)) {
      health.recordFailure(slug);
    }
    throw fetchFailure(url, err, { kind, slug, deadUrls });
  }
  // Successful fetch — clear the failure streak for this source.
  if (slug && health) health.recordSuccess(slug);

  const scan = scanForInjection(raw);
  if (scan.hit) {
    const names = scan.matches.map((m) => m.pattern).join(", ");
    throw new ToolError(
      "injection_detected",
      `Refusing to return ${url} — injection patterns detected (${names}). ` +
        `Don't retry this URL; try a different page from search_pages.`,
    );
  }
  return raw;
}

/**
 * 4xx (client error) doesn't indicate the vendor is down — a missing
 * page is a recoverable, page-specific issue. 5xx, timeouts, and
 * network errors do indicate vendor-side trouble; those count toward
 * the unreachable threshold.
 */
function isCountableFailure(err: unknown): boolean {
  if (!(err instanceof FetchError)) return true; // unknown error type — count it
  if (err.timedOut) return true;
  if (err.status === undefined) return true; // network/DNS error
  return err.status >= 500;
}

const STALE_PAGE_HINT =
  "The vendor's llms.txt may advertise a stale URL — call search_pages with the topic terms to find the current one.";

const STALE_INDEX_HINT =
  "The registered llms.txt / sitemap URL appears to be gone — try a different source from list_docs, or file an issue to update registry.json.";

function fetchFailure(
  url: string,
  err: unknown,
  { kind, slug, deadUrls }: Required<Pick<FetchAndScanOptions, "kind">> &
    Pick<FetchAndScanOptions, "slug" | "deadUrls">,
): ToolError {
  const status = err instanceof FetchError ? err.status : undefined;
  const baseMsg = err instanceof FetchError ? err.message : (err as Error).message;
  const isMissing = status === 404 || status === 410;

  if (!isMissing) {
    return new ToolError(
      "fetch_failed",
      `Could not fetch ${url}: ${baseMsg}. The vendor's host may be down — try again later, or fall back to a different source from list_docs.`,
    );
  }

  if (kind === "index") {
    return new ToolError(
      "fetch_failed",
      `Could not fetch ${url}: ${baseMsg}. ${STALE_INDEX_HINT}`,
    );
  }

  // Per-session dead-URL memo: mark the page so future searches in this
  // session can filter it out, breaking the 404-loop where search points
  // back at the same stale URL the assistant just failed on.
  if (deadUrls) deadUrls.add(url);

  const recovery = slug ? buildPageRecovery(url, slug) : undefined;
  return new ToolError(
    "fetch_failed",
    `Could not fetch ${url}: ${baseMsg}. ${STALE_PAGE_HINT}`,
    recovery ? { suggested_recovery: recovery } : undefined,
  );
}

function buildPageRecovery(url: string, slug: string): SuggestedRecovery | undefined {
  const query = queryFromUrlPath(url);
  if (!query) return undefined;
  return {
    tool: "search_pages",
    args: { source: slug, query },
    why: "Original URL 404'd; vendor likely restructured the docs. Topic terms derived from the failed URL path. The dead URL is auto-filtered from search results in this session.",
  };
}

/**
 * Filters out URLs the session has marked dead. Used by both search
 * tools so the assistant can't be pointed back at a known-stale URL by
 * suggested_recovery.
 */
export function filterDead<T>(
  items: ReadonlyArray<T>,
  urlOf: (item: T) => string,
  dead: DeadUrlSet | undefined,
): ReadonlyArray<T> {
  if (!dead || dead.size === 0) return items;
  return items.filter((item) => !dead.has(urlOf(item)));
}

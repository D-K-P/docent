/**
 * Verifies a URL's host (and optionally path prefix) is on a registry
 * entry's `approved_domains` allowlist. The first defense layer in
 * every page-level pipeline; runs before any network call.
 *
 * Two entry shapes:
 *   - `"docs.vendor.com"` — bare host, any path under it is allowed.
 *   - `{ host, path_prefix }` — host scoped to a path-segment prefix.
 *     Lets a source pull cross-domain primary sources (LICENSE on a
 *     GitHub org, trust pages, spec files) without opening that whole
 *     host. Path matching is segment-bounded — `/inngest` does NOT
 *     match `/inngestbar`, only `/inngest` itself or `/inngest/...`.
 *
 * Exact host match either way. No wildcards, no subdomain inheritance.
 * Case-insensitive on host, case-sensitive on path. Trailing dots
 * normalised. Only `https:` is accepted — `http:` is a cleartext
 * downgrade vector (MITM injects content, the LLM cites it), and
 * non-network schemes like `javascript:` / `data:` are never useful
 * for fetching docs.
 */
import type { ApprovedDomain } from "./registry.js";

export type DomainCheckResult =
  | { ok: true; url: URL }
  | { ok: false; reason: string };

function normaliseHost(host: string): string {
  return host.toLowerCase().replace(/\.$/, "");
}

/**
 * Segment-bounded prefix match: `path` must equal `prefix`, OR start
 * with `prefix` followed by `/`. So `/inngest` matches `/inngest` and
 * `/inngest/foo`, but NOT `/inngestbar`. This avoids the classic
 * substring-prefix footgun.
 */
function pathMatchesPrefix(path: string, prefix: string): boolean {
  if (path === prefix) return true;
  const stripped = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
  return path === stripped || path.startsWith(stripped + "/");
}

function describe(entry: ApprovedDomain): string {
  return typeof entry === "string"
    ? entry
    : `${entry.host}${entry.path_prefix}`;
}

export function checkDomain(
  rawUrl: string,
  approvedDomains: ReadonlyArray<ApprovedDomain>,
): DomainCheckResult {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: `Not a valid URL: ${rawUrl}` };
  }

  if (parsed.protocol !== "https:") {
    return {
      ok: false,
      reason: `URL scheme must be https, got ${parsed.protocol}`,
    };
  }

  const host = normaliseHost(parsed.hostname);
  const path = parsed.pathname;

  for (const entry of approvedDomains) {
    if (typeof entry === "string") {
      if (normaliseHost(entry) === host) return { ok: true, url: parsed };
      continue;
    }
    if (normaliseHost(entry.host) !== host) continue;
    if (pathMatchesPrefix(path, entry.path_prefix)) {
      return { ok: true, url: parsed };
    }
  }

  const allowed = approvedDomains.map(describe).join(", ");
  return {
    ok: false,
    reason: `Host "${host}" / path "${path}" is not in approved_domains [${allowed}]`,
  };
}

/**
 * Verifies a URL's host is on a registry entry's `approved_domains` list.
 *
 * Exact-match only — no wildcards, no subdomain inheritance. Case-insensitive,
 * trailing dots normalized. Rejects non-http(s) schemes (e.g. `javascript:`,
 * `data:`). The first defense layer in `get_api_page`; runs before any fetch.
 */
export type DomainCheckResult =
  | { ok: true; url: URL }
  | { ok: false; reason: string };

/**
 * Verify that `url`'s host exactly matches one of `approvedDomains`.
 *
 * Rules:
 *   - Must be parseable as a URL.
 *   - Scheme must be http or https.
 *   - Host comparison is case-insensitive, exact match (no wildcard, no subdomain match).
 *   - Trailing dot on the host is normalized away.
 */
export function checkDomain(
  rawUrl: string,
  approvedDomains: string[],
): DomainCheckResult {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: `Not a valid URL: ${rawUrl}` };
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return {
      ok: false,
      reason: `URL scheme must be http(s), got ${parsed.protocol}`,
    };
  }

  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  const allowed = approvedDomains.map((d) => d.toLowerCase().replace(/\.$/, ""));

  if (!allowed.includes(host)) {
    return {
      ok: false,
      reason: `Host "${host}" is not in approved_domains [${allowed.join(", ")}]`,
    };
  }

  return { ok: true, url: parsed };
}

/**
 * Thin fetch wrapper with a fixed User-Agent, a markdown-preferring
 * Accept header, a per-request timeout, a hard body-size cap, and
 * caller-driven redirect validation. Throws `FetchError` on non-2xx
 * responses, timeout, oversized body, or refused redirects.
 *
 * Kept small on purpose — small attack surface, single seam tests can
 * stub without monkey-patching global `fetch`. Redirects are followed
 * manually so the caller's allowlist runs on every hop (defeats SSRF
 * via vendor open-redirect or 302 to internal infra).
 */

const USER_AGENT = "docent/1.0.0 (+https://github.com/D-K-P/docent)";

/** Per-request timeout. Long enough for a slow CDN, short enough that
 *  a stuck vendor doesn't hang an MCP session. */
const FETCH_TIMEOUT_MS = 10_000;

/** Per-response body size ceiling. 5MB is well above any legitimate
 *  llms.txt, sitemap, or .d.ts and well below "exhausts the MCP host".
 *  Bodies are streamed and the read aborts when the cap is hit. */
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;

/** Hard cap on redirect hops per request. Most legitimate fetches see
 *  zero or one (e.g. unpkg `latest` -> resolved version). Five is
 *  generous; deeper chains are suspicious. */
const MAX_REDIRECTS = 5;

export class FetchError extends Error {
  status?: number;
  /** True when the failure was a timeout, not an HTTP response. */
  timedOut?: boolean;
  constructor(message: string, opts: { status?: number; timedOut?: boolean } = {}) {
    super(message);
    this.name = "FetchError";
    if (opts.status !== undefined) this.status = opts.status;
    if (opts.timedOut) this.timedOut = true;
  }
}

/**
 * Type alias for a stub-friendly fetcher. Tests inject one without
 * monkey-patching global `fetch`.
 */
export type Fetcher = (url: string) => Promise<string>;

/**
 * Caller-supplied redirect validator. Called with the absolute Location
 * URL for every 3xx hop. Returning `{ ok: false }` refuses the redirect
 * and surfaces the reason in the FetchError. If `checkRedirect` is
 * omitted, redirects throw — explicit opt-in only.
 */
export type RedirectCheck = { ok: true } | { ok: false; reason: string };
export type CheckRedirectFn = (url: string) => RedirectCheck;

export type FetchOptions = {
  signal?: AbortSignal;
  /** Cap on response body bytes. Default 5MB. */
  maxBytes?: number;
  /** Called on each 3xx Location target before re-issuing the request.
   *  If omitted, any 3xx throws. */
  checkRedirect?: CheckRedirectFn;
};

export async function fetchText(url: string, opts: FetchOptions = {}): Promise<string> {
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const checkRedirect = opts.checkRedirect;
  const originalUrl = url;
  let currentUrl = url;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const ownController = new AbortController();
    const timeoutId = setTimeout(() => ownController.abort(), FETCH_TIMEOUT_MS);
    const composedSignal = opts.signal
      ? AbortSignal.any([opts.signal, ownController.signal])
      : ownController.signal;

    try {
      const res = await fetch(currentUrl, {
        redirect: "manual",
        signal: composedSignal,
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "text/markdown, text/plain;q=0.9, */*;q=0.5",
        },
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        if (!location) {
          throw new FetchError(
            `GET ${currentUrl} returned HTTP ${res.status} with no Location header`,
            { status: res.status },
          );
        }
        if (hop >= MAX_REDIRECTS) {
          throw new FetchError(
            `GET ${originalUrl} exceeded ${MAX_REDIRECTS} redirect hops (last hop: ${currentUrl} -> ${location})`,
            { status: res.status },
          );
        }
        const next = resolveLocation(location, currentUrl);
        if (!checkRedirect) {
          throw new FetchError(
            `Refusing ${res.status} redirect from ${currentUrl} to ${next}: no checkRedirect provided`,
            { status: res.status },
          );
        }
        const check = checkRedirect(next);
        if (!check.ok) {
          throw new FetchError(
            `Refusing ${res.status} redirect from ${currentUrl} to ${next}: ${check.reason}`,
            { status: res.status },
          );
        }
        // Drain and continue to the next hop.
        await res.body?.cancel().catch(() => {});
        currentUrl = next;
        continue;
      }

      if (!res.ok) {
        throw new FetchError(`GET ${currentUrl} failed: HTTP ${res.status}`, {
          status: res.status,
        });
      }

      return await readBoundedText(res, maxBytes, currentUrl);
    } catch (err) {
      if (err instanceof FetchError) throw err;
      if ((err as Error)?.name === "AbortError") {
        throw new FetchError(
          `GET ${currentUrl} timed out after ${FETCH_TIMEOUT_MS}ms`,
          { timedOut: true },
        );
      }
      throw new FetchError(`GET ${currentUrl} failed: ${(err as Error).message}`);
    } finally {
      clearTimeout(timeoutId);
    }
  }

  // Unreachable: loop exits via return/throw. Defensive only.
  throw new FetchError(
    `GET ${originalUrl} exceeded ${MAX_REDIRECTS} redirect hops`,
  );
}

function resolveLocation(location: string, base: string): string {
  try {
    return new URL(location, base).toString();
  } catch {
    throw new FetchError(`Could not resolve redirect Location "${location}" against ${base}`);
  }
}

async function readBoundedText(
  res: Response,
  maxBytes: number,
  url: string,
): Promise<string> {
  const body = res.body;
  if (!body) return await res.text();

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new FetchError(
        `GET ${url} body exceeded ${maxBytes}-byte cap`,
        { status: res.status },
      );
    }
    chunks.push(value);
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8").decode(combined);
}

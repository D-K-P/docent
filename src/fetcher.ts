/**
 * Thin fetch wrapper with a fixed User-Agent, a markdown-preferring
 * Accept header, and a per-request timeout. Throws `FetchError` on
 * non-2xx responses or timeout.
 *
 * Kept tiny on purpose — small attack surface, single seam tests can
 * stub without monkey-patching global `fetch`.
 */

const USER_AGENT = "docent/0.1.0 (+https://github.com/D-K-P/docent)";

/** Per-request timeout. Long enough for a slow CDN, short enough that
 *  a stuck vendor doesn't hang an MCP session. */
const FETCH_TIMEOUT_MS = 10_000;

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

export async function fetchText(url: string, signal?: AbortSignal): Promise<string> {
  // Compose the caller's signal (if any) with our own timeout signal so
  // either source can abort the request.
  const ownController = new AbortController();
  const timeoutId = setTimeout(() => ownController.abort(), FETCH_TIMEOUT_MS);
  const composedSignal = signal
    ? AbortSignal.any([signal, ownController.signal])
    : ownController.signal;

  try {
    const res = await fetch(url, {
      redirect: "follow",
      signal: composedSignal,
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "text/markdown, text/plain;q=0.9, */*;q=0.5",
      },
    });
    if (!res.ok) {
      throw new FetchError(`GET ${url} failed: HTTP ${res.status}`, {
        status: res.status,
      });
    }
    return await res.text();
  } catch (err) {
    if (err instanceof FetchError) throw err;
    if ((err as Error)?.name === "AbortError") {
      throw new FetchError(
        `GET ${url} timed out after ${FETCH_TIMEOUT_MS}ms`,
        { timedOut: true },
      );
    }
    throw new FetchError(`GET ${url} failed: ${(err as Error).message}`);
  } finally {
    clearTimeout(timeoutId);
  }
}

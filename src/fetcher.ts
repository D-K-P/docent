/**
 * Thin fetch wrapper with a fixed User-Agent and a markdown-preferring Accept
 * header. Throws `FetchError` on non-2xx responses.
 *
 * Kept tiny on purpose — small attack surface, single seam tests can stub
 * without monkey-patching global `fetch`.
 */

const USER_AGENT = "docent/0.1.0 (+https://github.com/D-K-P/docent)";

export class FetchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FetchError";
  }
}

/**
 * Type alias for a stub-friendly fetcher. Tests inject one without
 * monkey-patching global `fetch`.
 */
export type Fetcher = (url: string) => Promise<string>;

export async function fetchText(
  url: string,
  signal?: AbortSignal,
): Promise<string> {
  const res = await fetch(url, {
    redirect: "follow",
    signal,
    headers: {
      "User-Agent": USER_AGENT,
      Accept: "text/markdown, text/plain;q=0.9, */*;q=0.5",
    },
  });

  if (!res.ok) {
    throw new FetchError(`GET ${url} failed: HTTP ${res.status}`);
  }

  return res.text();
}

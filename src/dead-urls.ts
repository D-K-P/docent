/**
 * Per-session memo of URLs proven dead by an HTTP 404/410 response.
 * Search tools filter these out of candidate pools so the assistant
 * doesn't loop on the same stale URL the suggested_recovery flow
 * pointed it back at.
 *
 * Bounded LRU so a long-running session can't grow unbounded; URLs are
 * canonicalised on insert and lookup so trailing-slash, fragment, and
 * query-param drift between the URL we fetched and the URL the search
 * index advertises doesn't silently defeat the filter.
 */
import { LruCache } from "./lru.js";

const DEAD_URL_CAPACITY = 500;

/**
 * Strips fragment and query, lowercases the host, drops a single
 * trailing slash from the path. Anything malformed falls back to the
 * raw string — better to over-match by exact-string than crash.
 */
function canonicalise(url: string): string {
  try {
    const u = new URL(url);
    u.hash = "";
    u.search = "";
    u.host = u.host.toLowerCase();
    if (u.pathname.length > 1 && u.pathname.endsWith("/")) {
      u.pathname = u.pathname.slice(0, -1);
    }
    return u.toString();
  } catch {
    return url;
  }
}

export class DeadUrlSet {
  private readonly cache = new LruCache<string, true>(DEAD_URL_CAPACITY);

  add(url: string): void {
    this.cache.set(canonicalise(url), true);
  }

  has(url: string): boolean {
    return this.cache.get(canonicalise(url)) === true;
  }

  get size(): number {
    return this.cache.size;
  }
}

export const createDeadUrlSet = (): DeadUrlSet => new DeadUrlSet();

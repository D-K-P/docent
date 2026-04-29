/**
 * Structural cache interface used across pipelines so callers can pass
 * either a plain Map (handy in tests) or a bounded LruCache (production).
 */
export interface CacheLike<K, V> {
  get(key: K): V | undefined;
  set(key: K, value: V): void;
  has(key: K): boolean;
}

/**
 * A Map-backed LRU cache. Insertion-ordered Map, with `get` re-inserting
 * to bump access recency and `set` evicting the oldest key when over
 * capacity. Bounded so a long-running MCP session doesn't accumulate
 * unbounded parsed-page state.
 *
 * No dependencies; behaviour intentionally narrow.
 */

export class LruCache<K, V> implements CacheLike<K, V> {
  private readonly store = new Map<K, V>();

  constructor(private readonly capacity: number) {
    if (capacity < 1) {
      throw new Error(`LruCache capacity must be >= 1, got ${capacity}`);
    }
  }

  get(key: K): V | undefined {
    const value = this.store.get(key);
    if (value === undefined) return undefined;
    // Bump recency: remove and re-insert so iteration order reflects use.
    this.store.delete(key);
    this.store.set(key, value);
    return value;
  }

  set(key: K, value: V): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.capacity) {
      const oldest = this.store.keys().next().value;
      if (oldest !== undefined) this.store.delete(oldest);
    }
    this.store.set(key, value);
  }

  has(key: K): boolean {
    return this.store.has(key);
  }

  get size(): number {
    return this.store.size;
  }
}

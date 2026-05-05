/**
 * Per-session, per-source health tracker. After N consecutive countable
 * failures (5xx, timeout, network error) on one source slug, the source
 * is marked unreachable for the rest of the session. Subsequent calls
 * to that source short-circuit with a `vendor_unreachable` error
 * instead of waiting on another timeout.
 *
 * 404/410 don't count — those are page-level "moved or removed", not
 * vendor-down signals, and they have their own recovery path
 * (suggested_recovery + dead-URL memo).
 */

const FAILURE_THRESHOLD = 3;

export class SourceHealth {
  private readonly failures = new Map<string, number>();
  private readonly unreachable = new Set<string>();

  isUnreachable(slug: string): boolean {
    return this.unreachable.has(slug);
  }

  recordFailure(slug: string): void {
    if (this.unreachable.has(slug)) return;
    const next = (this.failures.get(slug) ?? 0) + 1;
    this.failures.set(slug, next);
    if (next >= FAILURE_THRESHOLD) {
      this.unreachable.add(slug);
    }
  }

  recordSuccess(slug: string): void {
    this.failures.delete(slug);
  }

  /** Number of failures so far this session, before threshold. */
  failureCount(slug: string): number {
    return this.failures.get(slug) ?? 0;
  }
}

export const createSourceHealth = (): SourceHealth => new SourceHealth();

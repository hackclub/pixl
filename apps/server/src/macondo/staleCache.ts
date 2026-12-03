/**
 * A single-value cache that never makes a caller wait on a refresh it can
 * avoid: a fresh value is returned as is, a stale one is returned at once
 * while one background load replaces it, and only a caller with no value at
 * all waits for the load. Concurrent callers share one in-flight load.
 *
 * `load` resolves to null (or throws) when it failed; the last good value is
 * then kept, and the next stale read tries again after `retryAfterMs` so a
 * down upstream is not crawled once per request.
 */
export interface StaleCacheOptions<T> {
  readonly load: () => Promise<T | null>;
  readonly maxAgeMs: number;
  /** Backoff after a failed load. Defaults to 30 seconds. */
  readonly retryAfterMs?: number;
  readonly empty: T;
  readonly now?: () => number;
}

export function staleWhileRevalidate<T>(options: StaleCacheOptions<T>): () => Promise<T> {
  const now = options.now ?? Date.now;
  const retryAfterMs = options.retryAfterMs ?? 30_000;
  let entry: { readonly at: number; readonly value: T } | null = null;
  let retryAt = 0;
  let inflight: Promise<void> | null = null;
  // Read through a call so TypeScript does not keep a narrowing across await.
  const current = () => entry;

  function refresh(): Promise<void> {
    if (inflight) return inflight;
    let started: Promise<T | null>;
    try {
      started = options.load();
    } catch (error) {
      started = Promise.reject(error);
    }
    inflight = started
      .catch((error: unknown) => {
        console.error("[staleCache] load failed", error);
        return null;
      })
      .then((value) => {
        if (value === null) {
          retryAt = now() + retryAfterMs;
          return;
        }
        entry = { at: now(), value };
        retryAt = 0;
      })
      .finally(() => {
        inflight = null;
      });
    return inflight;
  }

  return async () => {
    const at = now();
    if (entry && at - entry.at < options.maxAgeMs) return entry.value;
    // A failed refresh leaves the stale value serving until the backoff ends.
    if (at < retryAt) return current()?.value ?? options.empty;
    const pending = refresh();
    if (entry) return entry.value;
    await pending;
    return current()?.value ?? options.empty;
  };
}

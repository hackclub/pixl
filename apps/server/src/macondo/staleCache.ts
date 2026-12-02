/**
 * A single-value cache that never makes a caller wait on a refresh it can
 * avoid: a fresh value is returned as is, a stale one is returned at once
 * while one background load replaces it, and only a caller with no value at
 * all waits for the load. Concurrent callers share one in-flight load.
 *
 * `load` resolves to null (or throws) when it failed; the last good value is
 * then kept, and the next stale read tries again.
 */
export interface StaleCacheOptions<T> {
  readonly load: () => Promise<T | null>;
  readonly maxAgeMs: number;
  readonly empty: T;
  readonly now?: () => number;
}

export function staleWhileRevalidate<T>(options: StaleCacheOptions<T>): () => Promise<T> {
  const now = options.now ?? Date.now;
  let entry: { readonly at: number; readonly value: T } | null = null;
  let inflight: Promise<void> | null = null;
  // Read through a call so TypeScript does not keep a narrowing across await.
  const current = () => entry;

  function refresh(): Promise<void> {
    if (inflight) return inflight;
    inflight = options
      .load()
      .catch((error: unknown) => {
        console.error("[staleCache] load failed", error);
        return null;
      })
      .then((value) => {
        if (value !== null) entry = { at: now(), value };
      })
      .finally(() => {
        inflight = null;
      });
    return inflight;
  }

  return async () => {
    if (entry && now() - entry.at < options.maxAgeMs) return entry.value;
    const pending = refresh();
    if (entry) return entry.value;
    await pending;
    return current()?.value ?? options.empty;
  };
}

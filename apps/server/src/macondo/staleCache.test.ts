import { describe, expect, test } from "bun:test";
import { staleWhileRevalidate } from "./staleCache.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function setup(maxAgeMs = 1000, retryAfterMs = 30_000) {
  let time = 0;
  const loads: Array<ReturnType<typeof deferred<string | null>>> = [];
  const get = staleWhileRevalidate<string>({
    load: () => {
      const next = deferred<string | null>();
      loads.push(next);
      return next.promise;
    },
    maxAgeMs,
    retryAfterMs,
    empty: "empty",
    now: () => time,
  });
  return {
    get,
    loads,
    advance: (ms: number) => {
      time += ms;
    },
  };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("staleWhileRevalidate", () => {
  test("concurrent cold reads share one load", async () => {
    const cache = setup();
    const first = cache.get();
    const second = cache.get();
    expect(cache.loads).toHaveLength(1);
    cache.loads[0]!.resolve("v1");
    expect(await first).toBe("v1");
    expect(await second).toBe("v1");
  });

  test("a fresh value is served without loading", async () => {
    const cache = setup();
    const cold = cache.get();
    cache.loads[0]!.resolve("v1");
    await cold;
    cache.advance(999);
    expect(await cache.get()).toBe("v1");
    expect(cache.loads).toHaveLength(1);
  });

  test("a stale value is served at once while one refresh runs", async () => {
    const cache = setup();
    const cold = cache.get();
    cache.loads[0]!.resolve("v1");
    await cold;
    cache.advance(1000);

    expect(await cache.get()).toBe("v1");
    expect(await cache.get()).toBe("v1");
    expect(cache.loads).toHaveLength(2);

    cache.loads[1]!.resolve("v2");
    await tick();
    expect(await cache.get()).toBe("v2");
    expect(cache.loads).toHaveLength(2);
  });

  test("a failed refresh keeps the last good value and backs off before retrying", async () => {
    const cache = setup();
    const cold = cache.get();
    cache.loads[0]!.resolve("v1");
    await cold;
    cache.advance(1000);

    expect(await cache.get()).toBe("v1");
    cache.loads[1]!.resolve(null);
    await tick();

    // Still serving the stale value, but no new crawl during the backoff.
    expect(await cache.get()).toBe("v1");
    expect(cache.loads).toHaveLength(2);

    cache.advance(30_000);
    expect(await cache.get()).toBe("v1");
    expect(cache.loads).toHaveLength(3);
  });

  test("a failed cold load returns the empty value and waits before retrying", async () => {
    const cache = setup();
    const cold = cache.get();
    cache.loads[0]!.resolve(null);
    expect(await cold).toBe("empty");

    expect(await cache.get()).toBe("empty");
    expect(cache.loads).toHaveLength(1);

    cache.advance(30_000);
    const retry = cache.get();
    expect(cache.loads).toHaveLength(2);
    cache.loads[1]!.resolve("v1");
    expect(await retry).toBe("v1");
  });

  test("a successful refresh clears the backoff", async () => {
    const cache = setup();
    const cold = cache.get();
    cache.loads[0]!.resolve(null);
    expect(await cold).toBe("empty");
    cache.advance(30_000);

    const retry = cache.get();
    cache.loads[1]!.resolve("v1");
    expect(await retry).toBe("v1");

    cache.advance(1000);
    expect(await cache.get()).toBe("v1");
    cache.loads[2]!.resolve("v2");
    await tick();
    expect(await cache.get()).toBe("v2");
  });

  test("a rejecting load is treated as a failure", async () => {
    const get = staleWhileRevalidate<string>({
      load: () => Promise.reject(new Error("boom")),
      maxAgeMs: 1000,
      empty: "empty",
    });
    expect(await get()).toBe("empty");
  });

  test("a synchronous throw is treated as a failure too", async () => {
    const get = staleWhileRevalidate<string>({
      load: () => {
        throw new Error("sync boom");
      },
      maxAgeMs: 1000,
      empty: "empty",
    });
    expect(await get()).toBe("empty");
  });
});

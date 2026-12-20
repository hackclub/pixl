import { afterEach, expect, test } from "bun:test";
import {
  fetchHackatimeTrust,
  fetchTrackedSecondsBetween,
  fetchTrackedSecondsSince,
  isRedHackatimeTrustLevel,
  normalizeHackatimeProjects,
  uniqueProjectNames,
} from "./api";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function stubSpans(calls: string[]) {
  globalThis.fetch = (async (url: string) => {
    calls.push(String(url));
    return new Response(JSON.stringify({ spans: [{ start_time: 2_000_000_000, end_time: 2_000_000_600 }] }));
  }) as unknown as typeof fetch;
}

test("uniqueProjectNames drops repeats and keeps order", () => {
  expect(uniqueProjectNames(["a", "b", "a", "c", "b"])).toEqual(["a", "b", "c"]);
});

test("repeated project names are counted once for tracked seconds since", async () => {
  const calls: string[] = [];
  stubSpans(calls);
  const total = await fetchTrackedSecondsSince("U1", null, ["proj", "proj", "proj"], 0);
  expect(total).toBe(600);
  expect(calls.length).toBe(1);
});

test("repeated project names are counted once for windowed tracked seconds", async () => {
  const calls: string[] = [];
  stubSpans(calls);
  const out = await fetchTrackedSecondsBetween("U1", null, ["proj", "proj"], [{ startUnix: 0, endUnix: 3_000_000_000 }]);
  expect(out.seconds[0]).toBe(600);
  expect(calls.length).toBe(1);
});

test("normalizeHackatimeProjects stringifies, dedupes in order and caps at 50", () => {
  expect(normalizeHackatimeProjects(["a", 1, "a", "b", 1])).toEqual(["a", "1", "b"]);
  expect(normalizeHackatimeProjects(Array.from({ length: 80 }, (_, i) => `p${i}`))).toHaveLength(50);
});

test("normalizeHackatimeProjects returns an empty list for anything that is not an array", () => {
  for (const bad of [undefined, null, "a", { 0: "a" }, 5]) expect(normalizeHackatimeProjects(bad)).toEqual([]);
});

test("isRedHackatimeTrustLevel only treats red/convicted as fraud", () => {
  for (const level of ["red", "RED", " convicted "]) expect(isRedHackatimeTrustLevel(level)).toBe(true);
  for (const level of ["blue", "green", "yellow", "", null, undefined]) {
    expect(isRedHackatimeTrustLevel(level)).toBe(false);
  }
});

test("fetchHackatimeTrust reads the user's public trust factor by Slack id", async () => {
  const calls: string[] = [];
  globalThis.fetch = (async (url: string) => {
    calls.push(String(url));
    return new Response(JSON.stringify({ trust_level: "red", trust_value: 1 }));
  }) as unknown as typeof fetch;
  expect(await fetchHackatimeTrust("U0123ABC")).toEqual({ level: "red", value: 1 });
  expect(calls).toHaveLength(1);
  expect(calls[0]).toContain("/api/v1/users/U0123ABC/trust_factor");
});

test("fetchHackatimeTrust fails closed (null) on HTTP errors, bad JSON, or missing ids", async () => {
  globalThis.fetch = (async () => new Response("not found", { status: 404 })) as unknown as typeof fetch;
  expect(await fetchHackatimeTrust("U404")).toBeNull();

  globalThis.fetch = (async () => new Response("not json", { status: 200 })) as unknown as typeof fetch;
  expect(await fetchHackatimeTrust("Ubad")).toBeNull();

  let called = 0;
  globalThis.fetch = (async () => {
    called++;
    return new Response("{}");
  }) as unknown as typeof fetch;
  expect(await fetchHackatimeTrust("  ")).toBeNull();
  expect(called).toBe(0);
});

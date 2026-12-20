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

test("trust lookup verifies the Slack ID on the authenticated profile", async () => {
  const calls: string[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push(new URL(url).pathname);
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer player-token");
    return Response.json({ slack_id: "U0123ABC", trust_factor: { trust_level: "red" } });
  }) as unknown as typeof fetch;
  expect(await fetchHackatimeTrust("U0123ABC", "player-token", "")).toEqual({ level: "red" });
  expect(await fetchHackatimeTrust("U9876XYZ", "player-token", "")).toBeNull();
  expect(calls).toEqual(["/api/v1/authenticated/me", "/api/v1/authenticated/me"]);
});

test("scoped trust lookup confirms the Slack ID on the exact Hackatime account", async () => {
  const calls: string[] = [];
  let accountSlackId = "U0123ABC";
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const { pathname, search } = new URL(url);
    calls.push(pathname + search);
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer scoped-key");
    return pathname.includes("lookup_slack_uid")
      ? Response.json({ user_id: 42, slack_uid: "U0123ABC" })
      : Response.json({ users: [{ id: 42, slack_uid: accountSlackId, trust_level: "red" }] });
  }) as unknown as typeof fetch;
  expect(await fetchHackatimeTrust("U0123ABC", null, "scoped-key")).toEqual({ level: "red" });
  expect(calls).toEqual([
    "/api/v1/users/lookup_slack_uid/U0123ABC",
    "/api/admin/v1/user/info_batch?ids=42",
  ]);

  accountSlackId = "U9876XYZ";
  expect(await fetchHackatimeTrust("U0123ABC", null, "scoped-key")).toBeNull();
});

test("trust lookup skips missing credentials and fails closed on bad responses", async () => {
  let called = 0;
  globalThis.fetch = (async () => {
    called++;
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
  expect(await fetchHackatimeTrust("U0123ABC", null, "")).toBeNull();
  expect(await fetchHackatimeTrust("  ", "player-token", "")).toBeNull();
  expect(called).toBe(0);
  expect(await fetchHackatimeTrust("U0123ABC", "player-token", "")).toBeNull();

  globalThis.fetch = (async () => new Response("not json")) as unknown as typeof fetch;
  expect(await fetchHackatimeTrust("U0123ABC", "player-token", "")).toBeNull();
});

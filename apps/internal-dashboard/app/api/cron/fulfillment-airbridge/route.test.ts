import { beforeEach, describe, expect, mock, test } from "bun:test";

// Partial upstream failures are a 200 with a warning; only a run where every
// record failed returns 503 (the scheduler's page signal).
let refresh: { checked: number; approved: number; errors: number; outcome: string } = {
  outcome: "refreshed", checked: 60, approved: 0, errors: 0,
};

mock.module("@/lib/eligibility/airbridgeCache", () => ({
  refreshAirbridgeCache: async () => refresh,
}));
mock.module("@/lib/audit", () => ({ audit: async () => {} }));
mock.module("@/lib/requestGuards", () => ({ bearerMatches: () => true }));

const { GET } = await import("./route");

async function call() {
  process.env.CRON_SECRET = "test-secret";
  return GET(new Request("http://x/api/cron/fulfillment-airbridge", {
    headers: { authorization: "Bearer test-secret" },
  }));
}

describe("fulfillment-airbridge cron status", () => {
  beforeEach(() => {
    refresh = { outcome: "refreshed", checked: 60, approved: 0, errors: 0 };
  });

  test("clean run is 200 and not partial", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect((await res.json()).partial).toBe(false);
  });

  test("some records failing is 200, flagged partial", async () => {
    refresh = { outcome: "refreshed", checked: 60, approved: 30, errors: 3 };
    const res = await call();
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.partial).toBe(true);
    expect(body.errors).toBe(3);
  });

  test("every record failing is 503", async () => {
    refresh = { outcome: "refreshed", checked: 60, approved: 0, errors: 60 };
    const res = await call();
    expect(res.status).toBe(503);
    expect((await res.json()).ok).toBe(false);
  });
});

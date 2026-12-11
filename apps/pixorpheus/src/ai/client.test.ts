import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { aiCall, AIError, NO_CREDITS, RATE_LIMITED } from "./client.js";

const realFetch = globalThis.fetch;
const realKey = process.env.OPENROUTER_API_KEY;

function mockStatus(status: number) {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: { message: "x", code: status } }), { status })) as typeof fetch;
}

beforeEach(() => {
  process.env.OPENROUTER_API_KEY = "test-key";
});
afterEach(() => {
  globalThis.fetch = realFetch;
  if (realKey === undefined) delete process.env.OPENROUTER_API_KEY;
  else process.env.OPENROUTER_API_KEY = realKey;
});

async function codeFor(status: number) {
  mockStatus(status);
  try {
    await aiCall({ messages: [] } as any);
  } catch (e) {
    return e instanceof AIError ? e.code : "other";
  }
  return "none";
}

describe("aiCall error mapping", () => {
  test("401 and 403 are hard auth failures, not transient", async () => {
    expect(await codeFor(401)).toBe(NO_CREDITS);
    expect(await codeFor(403)).toBe(NO_CREDITS);
  });
  test("402 stays no-credits, 429 and 500 stay silent/transient", async () => {
    expect(await codeFor(402)).toBe(NO_CREDITS);
    expect(await codeFor(429)).toBe(RATE_LIMITED);
    expect(await codeFor(500)).toBe(RATE_LIMITED);
  });
});

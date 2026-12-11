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

describe("provider config", () => {
  const saved = { url: process.env.PIXO_AI_BASE_URL, key: process.env.PIXO_AI_KEY };
  afterEach(() => {
    for (const [k, v] of [["PIXO_AI_BASE_URL", saved.url], ["PIXO_AI_KEY", saved.key]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  test("non-OpenRouter URL: own key, plain system text, no OpenRouter extras", async () => {
    process.env.PIXO_AI_BASE_URL = "https://api.mistral.ai/v1/chat/completions";
    process.env.PIXO_AI_KEY = "mistral-key";
    let seen: { url: string; init: RequestInit } | undefined;
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return new Response(JSON.stringify({ choices: [{ message: { content: "hi" } }] }));
    }) as unknown as typeof fetch;
    await aiCall({
      messages: [{ role: "system", content: [{ type: "text", text: "be pixo", cache_control: { type: "ephemeral" } }] }],
      plugins: [{ id: "web" }],
    } as any);
    expect(seen!.url).toBe("https://api.mistral.ai/v1/chat/completions");
    const headers = seen!.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer mistral-key");
    expect(headers["X-Title"]).toBeUndefined();
    const body = JSON.parse(seen!.init.body as string);
    expect(body.model).toBe("mistral-small-latest");
    expect(body.provider).toBeUndefined();
    expect(body.plugins).toBeUndefined();
    expect(body.messages[0].content).toBe("be pixo");
  });

  test("default stays OpenRouter with its extras", async () => {
    delete process.env.PIXO_AI_BASE_URL;
    delete process.env.PIXO_AI_KEY;
    let seen: { url: string; init: RequestInit } | undefined;
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return new Response(JSON.stringify({ choices: [{ message: { content: "hi" } }] }));
    }) as unknown as typeof fetch;
    await aiCall({ messages: [] } as any);
    expect(seen!.url).toContain("openrouter.ai");
    const body = JSON.parse(seen!.init.body as string);
    expect(body.provider).toEqual({ sort: "latency" });
    expect((seen!.init.headers as Record<string, string>)["X-Title"]).toBe("Pixorpheus");
  });
});

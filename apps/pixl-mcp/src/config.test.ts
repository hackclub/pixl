import { describe, expect, test } from "bun:test";
import { DEFAULT_API_URL, DEFAULT_TIMEOUT_MS, MIN_SERVICE_KEY_LENGTH, readConfig } from "./config.js";

const KEY = "k".repeat(MIN_SERVICE_KEY_LENGTH);

describe("readConfig", () => {
  test("requires a server-length service key", () => {
    expect(() => readConfig({})).toThrow("PIXL_MCP_SERVICE_KEY");
    expect(() => readConfig({ PIXL_MCP_SERVICE_KEY: "short" })).toThrow("PIXL_MCP_SERVICE_KEY");
    expect(readConfig({ PIXL_MCP_SERVICE_KEY: KEY }).serviceKey).toBe(KEY);
  });

  test("defaults to the production server and a sane timeout", () => {
    const config = readConfig({ PIXL_MCP_SERVICE_KEY: KEY });
    expect(config.apiUrl).toBe(DEFAULT_API_URL);
    expect(config.timeoutMs).toBe(DEFAULT_TIMEOUT_MS);
  });

  test("requires https except on loopback", () => {
    expect(() =>
      readConfig({ PIXL_MCP_SERVICE_KEY: KEY, PIXL_API_URL: "http://pixl.example.com" }),
    ).toThrow("https");
    expect(
      readConfig({ PIXL_MCP_SERVICE_KEY: KEY, PIXL_API_URL: "http://localhost:3000" }).apiUrl,
    ).toBe("http://localhost:3000");
    expect(
      readConfig({ PIXL_MCP_SERVICE_KEY: KEY, PIXL_API_URL: "http://127.0.0.1:3000" }).apiUrl,
    ).toBe("http://127.0.0.1:3000");
  });

  test("rejects credentials, paths, queries and fragments", () => {
    for (const bad of [
      "https://user:pass@pixl.example.com",
      "https://pixl.example.com/api",
      "https://pixl.example.com/?x=1",
      "https://pixl.example.com/#x",
    ]) {
      expect(() => readConfig({ PIXL_MCP_SERVICE_KEY: KEY, PIXL_API_URL: bad })).toThrow();
    }
  });

  test("bounds the timeout", () => {
    for (const bad of ["0", "99", "60001", "abc", "1.5"]) {
      expect(() =>
        readConfig({ PIXL_MCP_SERVICE_KEY: KEY, PIXL_MCP_TIMEOUT_MS: bad }),
      ).toThrow("PIXL_MCP_TIMEOUT_MS");
    }
    expect(
      readConfig({ PIXL_MCP_SERVICE_KEY: KEY, PIXL_MCP_TIMEOUT_MS: "2500" }).timeoutMs,
    ).toBe(2500);
  });
});

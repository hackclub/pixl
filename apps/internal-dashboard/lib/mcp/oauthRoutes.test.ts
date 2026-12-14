import { afterEach, describe, expect, test } from "bun:test";
import { baseUrl, configuredBaseUrl, mcpWwwAuthenticate } from "./oauthRoutes";

const saved = process.env.BASE_URL;

afterEach(() => {
  if (saved === undefined) delete process.env.BASE_URL;
  else process.env.BASE_URL = saved;
});

const req = (url = "https://dash.example/api/mcp") => new Request(url, { method: "POST" });

describe("baseUrl", () => {
  test("uses BASE_URL when set, trimming trailing slashes", () => {
    process.env.BASE_URL = "https://dash.example/";
    expect(configuredBaseUrl()).toBe("https://dash.example");
    expect(baseUrl(req())).toBe("https://dash.example");
    expect(baseUrl()).toBe("https://dash.example");
  });

  test("falls back to the request origin when BASE_URL is unset (never throws)", () => {
    delete process.env.BASE_URL;
    expect(configuredBaseUrl()).toBeNull();
    expect(baseUrl(req())).toBe("https://dash.example");
    expect(baseUrl()).toBeNull();
  });

  test("a malformed BASE_URL is treated as unset", () => {
    process.env.BASE_URL = "not a url";
    expect(configuredBaseUrl()).toBeNull();
    expect(baseUrl(req())).toBe("https://dash.example");
  });
});

describe("mcpWwwAuthenticate", () => {
  test("points at the protected-resource metadata of the configured base", () => {
    process.env.BASE_URL = "https://dash.example";
    expect(mcpWwwAuthenticate(req())).toBe(
      'Bearer realm="pixl-mcp", resource_metadata="https://dash.example/.well-known/oauth-protected-resource"',
    );
  });

  test("with BASE_URL unset it still answers, using the request origin (no 500)", () => {
    delete process.env.BASE_URL;
    expect(mcpWwwAuthenticate(req())).toBe(
      'Bearer realm="pixl-mcp", resource_metadata="https://dash.example/.well-known/oauth-protected-resource"',
    );
  });
});

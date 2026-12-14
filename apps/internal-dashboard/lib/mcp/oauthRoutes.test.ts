import { afterEach, describe, expect, test } from "bun:test";
import { authorizationServerResponse, baseUrl, configuredBaseUrl, mcpWwwAuthenticate, protectedResourceResponse } from "./oauthRoutes";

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

describe("protectedResourceResponse", () => {
  test("serves the RFC 9728 metadata for the configured base", async () => {
    process.env.BASE_URL = "https://dash.example";
    const res = protectedResourceResponse(req());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      resource: "https://dash.example/api/mcp",
      authorization_servers: ["https://dash.example"],
    });
  });

  test("falls back to the request origin when BASE_URL is unset", async () => {
    delete process.env.BASE_URL;
    const res = protectedResourceResponse(req());
    await expect(res.json()).resolves.toMatchObject({ resource: "https://dash.example/api/mcp" });
  });
});

describe("authorizationServerResponse", () => {
  test("advertises endpoints including revocation, for both discovery paths", async () => {
    process.env.BASE_URL = "https://dash.example";
    const res = authorizationServerResponse(req());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      issuer: "https://dash.example",
      authorization_endpoint: "https://dash.example/oauth/authorize",
      token_endpoint: "https://dash.example/oauth/token",
      registration_endpoint: "https://dash.example/oauth/register",
      revocation_endpoint: "https://dash.example/oauth/revoke",
    });
  });
});

describe("mcpWwwAuthenticate", () => {
  test("points at the protected-resource metadata of the configured base", () => {
    process.env.BASE_URL = "https://dash.example";
    expect(mcpWwwAuthenticate(req())).toBe(
      'Bearer realm="pixl-mcp", resource_metadata="https://dash.example/.well-known/oauth-protected-resource", scope="mcp"',
    );
  });

  test("with BASE_URL unset it still answers, using the request origin (no 500)", () => {
    delete process.env.BASE_URL;
    expect(mcpWwwAuthenticate(req())).toBe(
      'Bearer realm="pixl-mcp", resource_metadata="https://dash.example/.well-known/oauth-protected-resource", scope="mcp"',
    );
  });
});

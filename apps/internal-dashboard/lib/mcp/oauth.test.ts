import { describe, expect, test } from "bun:test";
import {
  escapeHtml,
  hashCode,
  isTrustedClientRedirect,
  isValidChallenge,
  newClientId,
  newCode,
  parseAuthorizeParams,
  pkceS256,
  redirectWith,
  validateRedirectUri,
  verifyPkce,
} from "./oauth";

// RFC 7636 appendix B test vector.
const RFC_VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const RFC_CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
const GOOD_PARAMS = () =>
  new URLSearchParams({
    response_type: "code",
    client_id: "pxc_test",
    redirect_uri: "https://claude.ai/api/mcp/auth_callback",
    code_challenge: RFC_CHALLENGE,
    code_challenge_method: "S256",
    state: "abc123",
  });

describe("PKCE", () => {
  test("S256 matches the RFC 7636 vector", () => {
    expect(pkceS256(RFC_VERIFIER)).toBe(RFC_CHALLENGE);
  });

  test("verifyPkce accepts the right verifier and rejects others", () => {
    expect(verifyPkce(RFC_VERIFIER, RFC_CHALLENGE)).toBe(true);
    expect(verifyPkce(RFC_VERIFIER + "x", RFC_CHALLENGE)).toBe(false);
    expect(verifyPkce("A".repeat(43), RFC_CHALLENGE)).toBe(false);
  });

  test("verifyPkce refuses malformed verifiers outright", () => {
    expect(verifyPkce("short", RFC_CHALLENGE)).toBe(false);
    expect(verifyPkce(undefined, RFC_CHALLENGE)).toBe(false);
    expect(verifyPkce(RFC_VERIFIER + "!", RFC_CHALLENGE)).toBe(false);
  });

  test("challenge must be a 43-char base64url S256 value", () => {
    expect(isValidChallenge(RFC_CHALLENGE)).toBe(true);
    expect(isValidChallenge("plain-text-challenge")).toBe(false);
    expect(isValidChallenge(undefined)).toBe(false);
  });
});

describe("validateRedirectUri", () => {
  test("allows https and loopback http", () => {
    expect(validateRedirectUri("https://claude.ai/api/mcp/auth_callback")).toBe("https://claude.ai/api/mcp/auth_callback");
    expect(validateRedirectUri("http://localhost:33418/callback")).toBe("http://localhost:33418/callback");
    expect(validateRedirectUri("http://127.0.0.1/cb")).toBe("http://127.0.0.1/cb");
  });

  test("refuses plain http to other hosts, fragments, userinfo and junk", () => {
    expect(validateRedirectUri("http://evil.example/cb")).toBeNull();
    expect(validateRedirectUri("https://claude.ai/cb#frag")).toBeNull();
    expect(validateRedirectUri("https://user:pw@claude.ai/cb")).toBeNull();
    expect(validateRedirectUri("javascript:alert(1)")).toBeNull();
    expect(validateRedirectUri("not a url")).toBeNull();
    expect(validateRedirectUri(42)).toBeNull();
    expect(validateRedirectUri("")).toBeNull();
  });
});

describe("parseAuthorizeParams", () => {
  test("accepts a well-formed PKCE request", () => {
    const r = parseAuthorizeParams(GOOD_PARAMS());
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.request.clientId).toBe("pxc_test");
      expect(r.request.state).toBe("abc123");
    }
  });

  test("bad client or redirect is shown to the person, never redirected", () => {
    const noClient = GOOD_PARAMS();
    noClient.delete("client_id");
    expect(parseAuthorizeParams(noClient)).toEqual({ ok: false, error: "invalid_client", redirectable: false });

    const badRedirect = GOOD_PARAMS();
    badRedirect.set("redirect_uri", "http://evil.example/cb");
    expect(parseAuthorizeParams(badRedirect)).toEqual({ ok: false, error: "invalid_redirect_uri", redirectable: false });
  });

  test("plain challenge method is refused (S256 only)", () => {
    const p = GOOD_PARAMS();
    p.set("code_challenge_method", "plain");
    const r = parseAuthorizeParams(p);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.redirectable).toBe(true);
  });

  test("implicit flow is refused", () => {
    const p = GOOD_PARAMS();
    p.set("response_type", "token");
    expect(parseAuthorizeParams(p)).toMatchObject({ ok: false, error: "unsupported_response_type" });
  });

  test("oversized state is refused", () => {
    const p = GOOD_PARAMS();
    p.set("state", "s".repeat(600));
    expect(parseAuthorizeParams(p)).toMatchObject({ ok: false, error: "invalid_request" });
  });
});

describe("codes and ids", () => {
  test("codes are long, distinct and hash to a stable digest", () => {
    const a = newCode();
    const b = newCode();
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(43);
    expect(hashCode(a)).toBe(hashCode(a));
    expect(hashCode(a)).not.toContain(a);
  });

  test("client ids are prefixed and unique", () => {
    expect(newClientId().startsWith("pxc_")).toBe(true);
    expect(newClientId()).not.toBe(newClientId());
  });
});

describe("redirectWith and escapeHtml", () => {
  test("adds code and state to the redirect", () => {
    const url = new URL(redirectWith("https://claude.ai/cb", { code: "xyz" }, "st"));
    expect(url.searchParams.get("code")).toBe("xyz");
    expect(url.searchParams.get("state")).toBe("st");
  });

  test("escapes markup in client names", () => {
    expect(escapeHtml(`<img src=x onerror="a">`)).toBe("&lt;img src=x onerror=&quot;a&quot;&gt;");
  });
});

describe("isTrustedClientRedirect", () => {
  test("Claude hosts and loopback are trusted", () => {
    expect(isTrustedClientRedirect("https://claude.ai/api/mcp/auth_callback")).toBe(true);
    expect(isTrustedClientRedirect("https://claude.com/cb")).toBe(true);
    expect(isTrustedClientRedirect("http://localhost:33418/cb")).toBe(true);
  });

  test("lookalike and arbitrary hosts are refused", () => {
    expect(isTrustedClientRedirect("https://claude.ai.evil.example/cb")).toBe(false);
    expect(isTrustedClientRedirect("https://evil.example/cb")).toBe(false);
    expect(isTrustedClientRedirect("https://notclaude.ai/cb")).toBe(false);
  });
});

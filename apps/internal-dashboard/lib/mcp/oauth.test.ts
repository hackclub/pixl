import { describe, expect, test } from "bun:test";
import {
  cleanClientName,
  CODE_TTL_MS,
  codeMatches,
  escapeHtml,
  hashCode,
  isSameOriginFormPost,
  isTrustedClientRedirect,
  isValidChallenge,
  newClientId,
  newCode,
  oauthTokenLabel,
  parseAuthorizeParams,
  pkceS256,
  REDIRECT_FORM_ACTION_SOURCES,
  redirectWith,
  safeEqual,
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

describe("cleanClientName", () => {
  test("strips control, zero-width and bidi-override characters", () => {
    expect(cleanClientName("My App")).toBe("My App");
    expect(cleanClientName("Evil\u202eClaude\u2066")).toBe("EvilClaude");
    expect(cleanClientName("a\u200bb\ufeffc")).toBe("abc");
    expect(cleanClientName("\u0001\u200f")).toBeNull();
    expect(cleanClientName("   ")).toBeNull();
    expect(cleanClientName(42)).toBeNull();
  });
});

describe("scope and resource validation", () => {
  test("code lifetime is 5 minutes (inside the RFC 6749 10-minute ceiling)", () => {
    expect(CODE_TTL_MS).toBe(300_000);
  });

  test("unknown scopes are refused, mcp (or no scope) is accepted", () => {
    const bad = GOOD_PARAMS();
    bad.set("scope", "openid");
    expect(parseAuthorizeParams(bad)).toMatchObject({ ok: false, error: "invalid_scope" });

    const extra = GOOD_PARAMS();
    extra.set("scope", "mcp offline_access");
    expect(parseAuthorizeParams(extra)).toMatchObject({ ok: false, error: "invalid_scope" });

    const good = GOOD_PARAMS();
    good.set("scope", "mcp");
    expect(parseAuthorizeParams(good).ok).toBe(true);
  });

  test("a resource naming another endpoint is refused; the MCP endpoint (slash-normalized) passes", () => {
    const expected = "https://dash.example/api/mcp";
    const bad = GOOD_PARAMS();
    bad.set("resource", "https://dash.example/other");
    expect(parseAuthorizeParams(bad, expected)).toMatchObject({ ok: false, error: "invalid_target" });

    const good = GOOD_PARAMS();
    good.set("resource", "https://dash.example/api/mcp/");
    expect(parseAuthorizeParams(good, expected).ok).toBe(true);

    // Without an expected resource the parameter is ignored (older callers).
    expect(parseAuthorizeParams(good).ok).toBe(true);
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

describe("codeMatches (verify before consuming)", () => {
  const row = {
    client_id: "pxc_test",
    redirect_uri: "https://claude.ai/api/mcp/auth_callback",
    code_challenge: RFC_CHALLENGE,
  };

  test("the right client, redirect and verifier match", () => {
    expect(codeMatches(row, "pxc_test", row.redirect_uri, RFC_VERIFIER)).toBe(true);
  });

  test("a wrong verifier does not match (so the code is not burned)", () => {
    expect(codeMatches(row, "pxc_test", row.redirect_uri, "A".repeat(43))).toBe(false);
    expect(codeMatches(row, "pxc_test", row.redirect_uri, RFC_VERIFIER + "x")).toBe(false);
    expect(codeMatches(row, "pxc_test", row.redirect_uri, undefined)).toBe(false);
  });

  test("another client or redirect does not match", () => {
    expect(codeMatches(row, "pxc_other", row.redirect_uri, RFC_VERIFIER)).toBe(false);
    expect(codeMatches(row, "pxc_test", "https://claude.ai/other", RFC_VERIFIER)).toBe(false);
    expect(codeMatches(row, "pxc_test", "http://localhost:9/cb", RFC_VERIFIER)).toBe(false);
  });
});

describe("safeEqual (consent CSRF check)", () => {
  test("equal values match, different values and lengths do not", () => {
    const csrf = crypto.randomUUID() + crypto.randomUUID();
    expect(safeEqual(csrf, csrf)).toBe(true);
    expect(safeEqual(csrf, crypto.randomUUID() + crypto.randomUUID())).toBe(false);
    expect(safeEqual(csrf, "")).toBe(false);
    expect(safeEqual(csrf, csrf.slice(0, -1))).toBe(false);
  });
});

describe("redirect form-action sources and token label", () => {
  test("form-action names only self, trusted hosts and loopback", () => {
    const sources = REDIRECT_FORM_ACTION_SOURCES.split(" ");
    expect(sources).toContain("'self'");
    expect(sources).toContain("https://claude.ai:*");
    expect(sources).toContain("https://claude.com:*");
    expect(sources).toContain("http://localhost:*");
    expect(sources).toContain("http://127.0.0.1:*");
    expect(sources).not.toContain("https://evil.example");
    expect(sources).not.toContain("*");
    for (const s of sources) expect(s).not.toMatch(/evil|example(?!$)/);
  });

  test("form-action sources track TRUSTED_CLIENT_HOSTS exactly, on any port", () => {
    // An arbitrary https host must never appear: only Claude's two hosts.
    // The :* port wildcard mirrors isTrustedClientRedirect, which checks
    // hostname only: a host source without a port is not guaranteed to
    // match a redirect to a non-default port in Chrome.
    const httpsSources = REDIRECT_FORM_ACTION_SOURCES.split(" ").filter((s) => s.startsWith("https://"));
    expect(httpsSources).toEqual(["https://claude.ai:*", "https://claude.com:*"]);
  });

  test("OAuth tokens are labelled by redirect host", () => {
    expect(oauthTokenLabel("https://claude.ai/api/mcp/auth_callback")).toBe("OAuth: claude.ai");
    expect(oauthTokenLabel("http://localhost:33418/callback")).toBe("OAuth: localhost:33418");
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

describe("isSameOriginFormPost", () => {
  const ours = "https://dash.pixl.hackclub.com";
  test("accepts our own Origin", () => {
    expect(isSameOriginFormPost(ours, "same-origin", ours)).toBe(true);
    expect(isSameOriginFormPost(ours, null, ours)).toBe(true);
  });
  test("accepts Origin: null only when the browser says the post is same-origin", () => {
    // What browsers send for a form POST from a no-referrer page.
    expect(isSameOriginFormPost("null", "same-origin", ours)).toBe(true);
    expect(isSameOriginFormPost("null", "cross-site", ours)).toBe(false);
    expect(isSameOriginFormPost("null", "same-site", ours)).toBe(false);
    expect(isSameOriginFormPost("null", "none", ours)).toBe(false);
    expect(isSameOriginFormPost("null", null, ours)).toBe(false);
  });
  test("refuses a foreign Origin even if Sec-Fetch-Site claims same-origin", () => {
    expect(isSameOriginFormPost("https://evil.example", "same-origin", ours)).toBe(false);
    expect(isSameOriginFormPost("https://dash.pixl.hackclub.com.evil.example", "same-origin", ours)).toBe(false);
    expect(isSameOriginFormPost("http://dash.pixl.hackclub.com", "same-origin", ours)).toBe(false);
  });
  test("a missing Origin needs Sec-Fetch-Site: same-origin", () => {
    expect(isSameOriginFormPost(null, null, ours)).toBe(false);
    expect(isSameOriginFormPost(null, "cross-site", ours)).toBe(false);
    expect(isSameOriginFormPost(null, "same-origin", ours)).toBe(true);
  });
});

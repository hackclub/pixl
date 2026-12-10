import { describe, expect, test } from "bun:test";
import {
  DEFAULT_TTL_DAYS,
  MAX_TTL_DAYS,
  bearerFrom,
  clampTtlDays,
  cleanLabel,
  generateToken,
  hashToken,
  looksLikeToken,
  tokenPrefix,
  tokenState,
} from "./tokens";

describe("tokens", () => {
  test("generated tokens are well-formed, unique and hash to 64 hex chars", () => {
    const a = generateToken();
    const b = generateToken();
    expect(looksLikeToken(a)).toBe(true);
    expect(a).not.toBe(b);
    expect(hashToken(a)).toMatch(/^[a-f0-9]{64}$/);
    expect(hashToken(a)).not.toBe(hashToken(b));
    expect(hashToken(a)).not.toContain(a);
  });

  test("looksLikeToken rejects other shapes", () => {
    expect(looksLikeToken("")).toBe(false);
    expect(looksLikeToken("pxm_short")).toBe(false);
    expect(looksLikeToken(`xxx_${"a".repeat(43)}`)).toBe(false);
    expect(looksLikeToken(`pxm_${"a".repeat(43)}`)).toBe(true);
    expect(looksLikeToken(`pxm_${"a".repeat(43)} `)).toBe(false);
    expect(looksLikeToken(`pxm_${"a".repeat(44)}`)).toBe(false);
  });

  test("the stored prefix is short and never the whole token", () => {
    const t = generateToken();
    expect(tokenPrefix(t).length).toBe(8);
    expect(t.startsWith(tokenPrefix(t))).toBe(true);
  });

  test("bearerFrom", () => {
    expect(bearerFrom("Bearer abc")).toBe("abc");
    expect(bearerFrom("bearer abc")).toBe("abc");
    expect(bearerFrom("Basic abc")).toBeNull();
    expect(bearerFrom("Bearer a b")).toBeNull();
    expect(bearerFrom(null)).toBeNull();
  });

  test("labels lose control characters and are capped", () => {
    expect(cleanLabel("  my\u001b[31m laptop\n ")).toBe("my[31m laptop");
    expect(cleanLabel("x".repeat(200)).length).toBe(60);
    expect(cleanLabel(undefined)).toBe("");
  });

  test("lifetimes are clamped", () => {
    expect(clampTtlDays(undefined)).toBe(DEFAULT_TTL_DAYS);
    expect(clampTtlDays(0)).toBe(DEFAULT_TTL_DAYS);
    expect(clampTtlDays(-5)).toBe(DEFAULT_TTL_DAYS);
    expect(clampTtlDays(7)).toBe(7);
    expect(clampTtlDays(10_000)).toBe(MAX_TTL_DAYS);
  });

  test("tokenState", () => {
    const now = Date.parse("2026-12-10T00:00:00Z");
    const future = "2026-12-20T00:00:00Z";
    const past = "2026-12-01T00:00:00Z";
    expect(tokenState({ expires_at: future, revoked_at: null }, now)).toBe("active");
    expect(tokenState({ expires_at: past, revoked_at: null }, now)).toBe("expired");
    expect(tokenState({ expires_at: future, revoked_at: past }, now)).toBe("revoked");
  });
});

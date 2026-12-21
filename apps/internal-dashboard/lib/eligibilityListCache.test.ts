import { beforeEach, describe, expect, test } from "bun:test";
import type { EligibilityResult } from "@/lib/eligibility/engine";
import {
  ELIGIBILITY_HANDOFF_MS,
  ELIGIBILITY_LIST_TTL_MS,
  handOffEligibility,
  takeFreshEligibility,
  clearEligibilityListCache,
  getCachedEligibility,
  orderFingerprint,
  setCachedEligibility,
} from "./eligibilityListCache";

const result = { status: "covered" } as unknown as EligibilityResult;

describe("eligibility list cache", () => {
  beforeEach(() => clearEligibilityListCache());

  test("returns a fresh entry with the same fingerprint", () => {
    const fp = orderFingerprint({ status: "pending" }, "2026-12-01T00:00:00Z");
    setCachedEligibility(1, fp, result, 1000);
    expect(getCachedEligibility(1, fp, 1000 + ELIGIBILITY_LIST_TTL_MS - 1)).toBe(result);
  });

  test("expires after the TTL", () => {
    const fp = orderFingerprint({ status: "pending" }, "2026-12-01T00:00:00Z");
    setCachedEligibility(1, fp, result, 1000);
    expect(getCachedEligibility(1, fp, 1000 + ELIGIBILITY_LIST_TTL_MS)).toBeUndefined();
  });

  test("misses when the order changed stage", () => {
    setCachedEligibility(1, orderFingerprint({ status: "pending" }, "a"), result, 1000);
    expect(getCachedEligibility(1, orderFingerprint({ status: "claimed" }, "b"), 1001)).toBeUndefined();
  });

  test("misses when the order was flagged", () => {
    setCachedEligibility(1, orderFingerprint({ status: "pending" }, "a"), result, 1000);
    expect(getCachedEligibility(1, orderFingerprint({ status: "pending", flagged_at: "x" }, "a"), 1001)).toBeUndefined();
  });
});

describe("eligibility handoff after an action", () => {
  beforeEach(() => clearEligibilityListCache());
  const fp = orderFingerprint({ status: "claimed" }, "2026-12-21T10:00:00Z");

  test("hands a live result to the next render once", () => {
    handOffEligibility(7, fp, result, 1000);
    expect(takeFreshEligibility(7, fp, 1001)).toBe(result);
    expect(takeFreshEligibility(7, fp, 1002)).toBeUndefined();
    // Still usable as a list badge.
    expect(getCachedEligibility(7, fp, 1003)).toBe(result);
  });

  test("expires after the handoff window", () => {
    handOffEligibility(7, fp, result, 1000);
    expect(takeFreshEligibility(7, fp, 1000 + ELIGIBILITY_HANDOFF_MS)).toBeUndefined();
  });

  test("is refused when the order moved on", () => {
    handOffEligibility(7, fp, result, 1000);
    const later = orderFingerprint({ status: "ordered" }, "2026-12-21T10:00:05Z");
    expect(takeFreshEligibility(7, later, 1001)).toBeUndefined();
  });

  test("a plain list entry is never handed off", () => {
    setCachedEligibility(7, fp, result, 1000);
    expect(takeFreshEligibility(7, fp, 1001)).toBeUndefined();
  });
});

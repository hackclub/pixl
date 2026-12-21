import { beforeEach, describe, expect, test } from "bun:test";
import type { EligibilityResult } from "@/lib/eligibility/engine";
import {
  ELIGIBILITY_LIST_TTL_MS,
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

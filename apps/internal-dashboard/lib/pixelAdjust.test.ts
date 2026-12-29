import { describe, expect, test } from "bun:test";
import { MAX_MANUAL_PIXELS, adjustPixelsErrorMessage, parseWholePixels } from "./pixelAdjust";

describe("parseWholePixels", () => {
  test("accepts a normal whole number", () => {
    expect(parseWholePixels("250")).toEqual({ ok: true, amount: 250 });
    expect(parseWholePixels("  42 ")).toEqual({ ok: true, amount: 42 });
  });

  test("refuses the reported 24-digit input with a clear message", () => {
    const result = parseWholePixels("999999999999999999999999");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("more pixels than the ledger can hold");
  });

  test("says too large, not invalid, for digit strings past double range", () => {
    // ~310 digits parses to Infinity in JS; it must still get the size message.
    for (const huge of ["9".repeat(310), "9".repeat(2000), "1e400"]) {
      const result = parseWholePixels(huge);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toContain("more pixels than the ledger can hold");
    }
  });

  test("refuses anything past the safe integer limit", () => {
    expect(parseWholePixels(String(MAX_MANUAL_PIXELS + 2)).ok).toBe(false);
    expect(parseWholePixels(String(MAX_MANUAL_PIXELS)).ok).toBe(true);
  });

  test("refuses empty, zero, negative and non-numeric input", () => {
    for (const bad of ["", "   ", "0", "-5", "abc", "Infinity", "NaN"]) {
      expect(parseWholePixels(bad).ok).toBe(false);
    }
  });

  test("rounds decimals the same way the dollar converter does", () => {
    expect(parseWholePixels("12.4")).toEqual({ ok: true, amount: 12 });
    expect(parseWholePixels("12.5")).toEqual({ ok: true, amount: 13 });
  });
});

describe("adjustPixelsErrorMessage", () => {
  test("explains bigint overflow", () => {
    expect(adjustPixelsErrorMessage("bigint out of range")).toContain("too large");
  });

  test("explains a missing player", () => {
    expect(
      adjustPixelsErrorMessage('insert or update on table "pixel_transactions" violates foreign key constraint'),
    ).toContain("no longer exists");
  });

  test("falls back to a retry message that says nothing changed", () => {
    const msg = adjustPixelsErrorMessage("connection terminated unexpectedly");
    expect(msg).toContain("Couldn't adjust pixels");
    expect(msg).toContain("Nothing was changed");
    expect(msg).not.toContain("connection terminated");
  });
});

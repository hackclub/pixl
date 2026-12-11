import { describe, expect, test } from "bun:test";
import { parseUsdAmount } from "./usdAmount";

describe("parseUsdAmount", () => {
  test("plain dot and comma decimals", () => {
    expect(parseUsdAmount("100.00")).toBe(100);
    expect(parseUsdAmount("100,00")).toBe(100);
    expect(parseUsdAmount("22,2")).toBe(22.2);
    expect(parseUsdAmount(" $ 10.5 ")).toBe(10.5);
  });
  test("thousands separators", () => {
    expect(parseUsdAmount("1,234.56")).toBe(1234.56);
    expect(parseUsdAmount("1.234,56")).toBe(1234.56);
    expect(parseUsdAmount("1,234")).toBe(1234);
  });
  test("rounds to cents", () => {
    expect(parseUsdAmount("10.005")).toBe(10.01);
  });
  test("rejects junk and negatives", () => {
    for (const bad of ["", "abc", "-5", "1e3", "10.5.5", null, undefined, "NaN"]) {
      expect(parseUsdAmount(bad)).toBeNull();
    }
  });
});

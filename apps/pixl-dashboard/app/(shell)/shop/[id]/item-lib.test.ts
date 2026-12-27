import { describe, expect, test } from "bun:test";
import { MAX_QUANTITY, parseQuantity, stepQuantity } from "./item-lib";

describe("parseQuantity", () => {
  test("whole numbers in range", () => {
    expect(parseQuantity("1")).toBe(1);
    expect(parseQuantity("12")).toBe(12);
    expect(parseQuantity(String(MAX_QUANTITY))).toBe(MAX_QUANTITY);
  });

  test("text that isn't a quantity yet leaves the order alone", () => {
    for (const text of ["", " ", "0", "-3", "1.5", "abc", "1000"]) expect(parseQuantity(text)).toBeNull();
  });
});

test("stepQuantity stays between 1 and the maximum", () => {
  expect(stepQuantity(1, -1)).toBe(1);
  expect(stepQuantity(1, 1)).toBe(2);
  expect(stepQuantity(MAX_QUANTITY, 1)).toBe(MAX_QUANTITY);
});

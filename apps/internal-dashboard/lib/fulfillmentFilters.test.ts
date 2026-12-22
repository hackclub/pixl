import { describe, expect, test } from "bun:test";
import {
  EMPTY_FILTERS,
  activeFilterCount,
  filterParams,
  hasDbFilters,
  parseFilters,
  toggle,
} from "./fulfillmentFilters";

describe("parseFilters", () => {
  test("reads comma-separated values in canonical order without duplicates", () => {
    const f = parseFilters({ elig: "restricted,covered,covered", type: "tech,grants" });
    expect(f.elig).toEqual(["covered", "restricted"]);
    expect(f.type).toEqual(["grants", "tech"]);
  });
  test("keeps old single-value links working", () => {
    expect(parseFilters({ verify: "verified" }).verify).toEqual(["verified"]);
  });
  test("accepts repeated params", () => {
    expect(parseFilters({ region: ["EUROPE", "US"] }).region).toEqual(["US", "EUROPE"]);
  });
  test("drops unknown values", () => {
    const f = parseFilters({ elig: "nope", type: "x'--", wait: "5", by: "bad id,U0ABC123", flag: "beacon,zzz" });
    expect(f).toEqual({ ...EMPTY_FILTERS, by: ["U0ABC123"], flag: ["beacon"] });
  });
  test("caps how many fulfillers one URL can name", () => {
    const by = Array.from({ length: 80 }, (_, i) => `U${String(i).padStart(8, "0")}`).join(",");
    expect(parseFilters({ by }).by).toHaveLength(25);
  });
});

describe("filter helpers", () => {
  test("toggle adds and removes", () => {
    expect(toggle(["a"], "b")).toEqual(["a", "b"]);
    expect(toggle(["a", "b"], "a")).toEqual(["b"]);
  });
  test("round-trips through URL params", () => {
    const f = parseFilters({ elig: "covered,unverified", wait: "7", by: "U0ABC123" });
    expect(parseFilters(Object.fromEntries(filterParams(f)))).toEqual(f);
  });
  test("counts every selected value", () => {
    expect(activeFilterCount(EMPTY_FILTERS)).toBe(0);
    expect(activeFilterCount(parseFilters({ elig: "covered,unverified", wait: "3" }))).toBe(3);
  });
  test("eligibility and verification alone need no database filtering", () => {
    expect(hasDbFilters(parseFilters({ elig: "covered", verify: "verified" }))).toBe(false);
    expect(hasDbFilters(parseFilters({ wait: "3" }))).toBe(true);
    expect(hasDbFilters(parseFilters({ flag: "flagged" }))).toBe(true);
  });
});

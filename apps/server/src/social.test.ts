import { describe, expect, test } from "bun:test";
import { isUserId } from "./social.js";

const VALID = "123e4567-e89b-42d3-a456-426614174000";

// The friend routes feed request-body ids straight into uuid columns via
// isUserId, so a malformed id has to fail here (400) instead of reaching
// Postgres as a cast error an error-oracle probe could read.
describe("isUserId", () => {
  test("accepts a canonical lowercase uuid", () => {
    expect(isUserId(VALID)).toBe(true);
  });

  test("accepts uppercase hex", () => {
    expect(isUserId("123E4567-E89B-42D3-A456-426614174000")).toBe(true);
  });

  test("rejects non-strings", () => {
    const values: unknown[] = [null, undefined, 42, true, {}, [], [VALID]];
    for (const v of values) expect(isUserId(v)).toBe(false);
  });

  test("rejects malformed uuids", () => {
    const bad = [
      "",
      "123e4567-e89b-42d3-a456", // too short
      "123e4567-e89b-42d3-a456-426614174000-00", // too long
      "123e4567e89b42d3a456426614174000", // missing dashes
      "123e4567-e89b-42d3-a456-42661417400g", // non-hex
      "123e4567-e89b-42d3-a456-42661417400", // short last group
      "123e4567-e89b-42d3-a456-426614174000 ", // trailing space
      " 123e4567-e89b-42d3-a456-426614174000", // leading space
      "123e4567-e89b-42d3-a456-426614174000\n", // trailing newline
    ];
    for (const v of bad) expect(isUserId(v)).toBe(false);
  });

  test("rejects filter-injection shapes before they can reach the friends query", () => {
    const hostile = [
      `x",addressee_id.eq."y`,
      "00000000-0000-0000-0000-000000000000' --",
      "a.eq.1,addressee_id.eq.b",
      "00000000-0000-0000-0000-000000000000)",
      "null",
    ];
    for (const v of hostile) expect(isUserId(v)).toBe(false);
  });

  test("narrows unknown to string for the type guard", () => {
    const v: unknown = VALID;
    if (isUserId(v)) {
      const s: string = v;
      expect(s).toBe(VALID);
    } else {
      throw new Error("isUserId rejected a valid uuid");
    }
  });
});

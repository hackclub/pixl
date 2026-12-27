import { describe, expect, test } from "bun:test";
import { CODE_RE, normalizeCode, normalizeSlackId, requestCodeError, SLACK_ID_RE, submitFormError } from "./form-lib";

describe("normalizeSlackId", () => {
  test.each(["U0ABCDEFG", " u0abcdefg ", "<@U0ABCDEFG>", "@u0abcdefg"])("cleans %p", (raw) => {
    expect(normalizeSlackId(raw)).toBe("U0ABCDEFG");
  });

  test("a display name is still refused", () => {
    expect(SLACK_ID_RE.test(normalizeSlackId("orpheus"))).toBe(false);
  });
});

describe("normalizeCode", () => {
  test("keeps the six digits however they were pasted", () => {
    expect(normalizeCode(" 123 456 ")).toBe("123456");
    expect(normalizeCode("123-4567")).toBe("123456");
  });

  test("too short stays invalid", () => {
    expect(CODE_RE.test(normalizeCode("12 34"))).toBe(false);
  });
});

test("rate limits and outages get their own copy", () => {
  expect(requestCodeError("rate_limited")).toContain("Too many");
  expect(submitFormError("http_429")).toContain("Too many");
  expect(submitFormError("server_unreachable")).toContain("answers are still here");
  expect(submitFormError("whatever")).toContain("Something went wrong");
});

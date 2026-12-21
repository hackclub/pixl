import { describe, expect, test } from "bun:test";
import { isStaleDeployError } from "./staleDeploy";

describe("isStaleDeployError", () => {
  test("matches the server and browser stale-action messages", () => {
    expect(isStaleDeployError(new Error('Failed to find Server Action "7f45"'))).toBe(true);
    expect(isStaleDeployError(new Error('Server Action "7f45" was not found on the server.'))).toBe(true);
    expect(isStaleDeployError(new Error("This request might be from an older or newer deployment."))).toBe(true);
  });

  test("ignores unrelated errors", () => {
    expect(isStaleDeployError(new Error("connection reset"))).toBe(false);
    expect(isStaleDeployError("boom")).toBe(false);
    expect(isStaleDeployError(undefined)).toBe(false);
  });
});

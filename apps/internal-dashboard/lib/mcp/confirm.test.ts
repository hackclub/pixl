import { describe, expect, test } from "bun:test";
import { CONFIRM_TTL_MS, confirmTag, signConfirm, verifyConfirm } from "./confirm";

const secret = "k".repeat(40);
const b = { slackId: "U1", userId: "u", mode: "grant", amount: 5, reason: "because" };

describe("confirm tokens", () => {
  test("verify only for the same binding, same key, before expiry", () => {
    const t = signConfirm(secret, b, 1000);
    expect(verifyConfirm(secret, t, b, 1000 + 10)).toBe(true);
    expect(verifyConfirm(secret, t, { ...b, amount: 6 }, 1010)).toBe(false);
    expect(verifyConfirm(secret, t, { ...b, slackId: "U2" }, 1010)).toBe(false);
    expect(verifyConfirm("x".repeat(40), t, b, 1010)).toBe(false);
    expect(verifyConfirm(secret, t, b, 1000 + CONFIRM_TTL_MS + 1)).toBe(false);
  });
  test("a token with a forged far-future expiry is refused", () => {
    const t = signConfirm(secret, b, 1000);
    const forged = `${1000 + 10 * CONFIRM_TTL_MS}.${t.split(".")[1]}`;
    expect(verifyConfirm(secret, forged, b, 1010)).toBe(false);
  });
  test("tags are short and url-safe", () => {
    expect(confirmTag(signConfirm(secret, b, 1000))).toMatch(/^[A-Za-z0-9_-]{16}$/);
  });
});

import { describe, expect, it } from "bun:test";
import { shopClosedFor, shopExtensionFromEnv } from "./shopClosed.js";

const closesAt = new Date("2026-12-26T15:00:00Z");
const owners = new Set(["UOWNER1"]);
const none = { ids: new Set<string>(), until: null };
const ext = { ids: new Set(["UEXTEND1"]), until: new Date("2026-12-28T15:00:00Z") };

describe("shopClosedFor", () => {
  it("stays open before the closing date", () => {
    expect(shopClosedFor("UPLAYER", new Date("2026-12-26T14:59:59Z"), owners, closesAt, none)).toBe(false);
  });
  it("closes for players at the closing date", () => {
    expect(shopClosedFor("UPLAYER", new Date("2026-12-26T15:00:00Z"), owners, closesAt, none)).toBe(true);
    expect(shopClosedFor(undefined, new Date("2026-12-27T00:00:00Z"), owners, closesAt, none)).toBe(true);
  });
  it("stays open for owners", () => {
    expect(shopClosedFor("UOWNER1", new Date("2026-12-27T00:00:00Z"), owners, closesAt, none)).toBe(false);
  });
  it("keeps extended players open until the extension date only", () => {
    expect(shopClosedFor("UEXTEND1", new Date("2026-12-27T10:00:00Z"), owners, closesAt, ext)).toBe(false);
    expect(shopClosedFor("UEXTEND1", new Date("2026-12-28T15:00:00Z"), owners, closesAt, ext)).toBe(true);
    expect(shopClosedFor("UPLAYER", new Date("2026-12-27T10:00:00Z"), owners, closesAt, ext)).toBe(true);
  });
});

describe("shopExtensionFromEnv", () => {
  it("ignores the ids when the date is missing or invalid", () => {
    expect(shopExtensionFromEnv({ SHOP_EXTENSION_SLACK_IDS: "UEXTEND1" }).until).toBeNull();
    expect(shopExtensionFromEnv({ SHOP_EXTENSION_SLACK_IDS: "UEXTEND1", SHOP_EXTENSION_UNTIL: "nope" }).until).toBeNull();
    const e = shopExtensionFromEnv({ SHOP_EXTENSION_SLACK_IDS: "UEXTEND1", SHOP_EXTENSION_UNTIL: "2026-12-28T15:00:00Z" });
    expect(e.until?.toISOString()).toBe("2026-12-28T15:00:00.000Z");
    expect(e.ids.has("UEXTEND1")).toBe(true);
  });
});

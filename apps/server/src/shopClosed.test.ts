import { describe, expect, it } from "bun:test";
import { shopClosedFor } from "./shopClosed.js";

const closesAt = new Date("2026-12-26T15:00:00Z");
const owners = new Set(["UOWNER1"]);

describe("shopClosedFor", () => {
  it("stays open before the closing date", () => {
    expect(shopClosedFor("UPLAYER", new Date("2026-12-26T14:59:59Z"), owners, closesAt)).toBe(false);
  });
  it("closes for players at the closing date", () => {
    expect(shopClosedFor("UPLAYER", new Date("2026-12-26T15:00:00Z"), owners, closesAt)).toBe(true);
    expect(shopClosedFor(undefined, new Date("2026-12-27T00:00:00Z"), owners, closesAt)).toBe(true);
  });
  it("stays open for owners", () => {
    expect(shopClosedFor("UOWNER1", new Date("2026-12-27T00:00:00Z"), owners, closesAt)).toBe(false);
  });
});

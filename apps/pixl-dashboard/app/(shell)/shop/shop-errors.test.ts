import { describe, expect, test } from "bun:test";
import { shopError } from "./shop-errors";

describe("shopError", () => {
  test("uses price/balance for insufficient", () => {
    expect(shopError("insufficient", { price: 1200, balance: 350.4 })).toBe(
      "Not enough pixels for that: it costs 1,200 and you have 350.",
    );
    expect(shopError("insufficient")).toBe("Not enough pixels for that.");
  });
  test("trophy XP and region", () => {
    expect(shopError("not_eligible", { xp: 41.9, need: 100 })).toBe("Not yet, you're at 41 / 100 XP.");
    expect(shopError("wrong_region", { region: "eu" })).toContain("(EU)");
    expect(shopError("wrong_region", { region: "ASIA", itemRegion: "EUROPE" })).toBe(
      "This one is sold in EUROPE, but your delivery address is in ASIA. Switch your shop region to ASIA (top of the shop) to buy it.",
    );
    expect(shopError("sold_out")).toBe("That option just sold out, pick another.");
  });
});

describe("server security codes", () => {
  test("shop_closed says so plainly", () => {
    expect(shopError("shop_closed")).toContain("The shop is closed");
  });

  test("unsupported_country points to #pixl-help instead of a region switch", () => {
    const msg = shopError("unsupported_country");
    expect(msg).toContain("#pixl-help");
    expect(msg).not.toContain("Switch your shop region");
  });

  test("locked (beacon / trial gate on buy) explains how it unlocks", () => {
    expect(shopError("locked")).toContain("Beacon nomination or an approved Trial project");
  });
});

import { describe, expect, test } from "bun:test";
import { PROMOS, PROMO_ROTATE_MS, nextPromoIndex, promoUrl } from "./promos";

describe("promo rotation", () => {
  test("rotates every 10 seconds", () => {
    expect(PROMO_ROTATE_MS).toBe(10_000);
  });

  test("a single promo stays put", () => {
    expect(nextPromoIndex(0, 1)).toBe(0);
    expect(nextPromoIndex(0, 0)).toBe(0);
  });

  test("two promos alternate", () => {
    expect(nextPromoIndex(0, 2)).toBe(1);
    expect(nextPromoIndex(1, 2)).toBe(0);
  });

  test("ids are unique", () => {
    const ids = PROMOS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("promoUrl", () => {
  test("tags the link with source, medium and campaign", () => {
    const crossroads = PROMOS.find((p) => p.id === "crossroads")!;
    const url = new URL(promoUrl(crossroads, "dashboard_banner"));
    expect(url.origin).toBe("https://crossroads.hackclub.com");
    expect(url.searchParams.get("utm_source")).toBe("pixl");
    expect(url.searchParams.get("utm_medium")).toBe("dashboard_banner");
    expect(url.searchParams.get("utm_campaign")).toBe("crossroads");
  });
});

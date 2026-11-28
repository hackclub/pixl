import { describe, expect, test } from "bun:test";
import { summarizePixelSources } from "./pixelSources";

describe("summarizePixelSources", () => {
  test("groups related reasons and nets refunds against spends", () => {
    const sources = summarizePixelSources([
      { reason: "project_approved", amount: 1000, count: 1 },
      { reason: "review_reverted", amount: -200, count: 1 },
      { reason: "shop_purchase", amount: -300, count: 2 },
      { reason: "shop_refund", amount: 50, count: 1 },
      { reason: "manual_grant", amount: 25, count: 1 },
    ]);

    expect(sources.find((s) => s.key === "projects")).toMatchObject({ amount: 800, count: 2 });
    expect(sources.find((s) => s.key === "shop")).toMatchObject({ amount: -250, count: 3 });
    expect(sources.find((s) => s.key === "staff")).toMatchObject({ amount: 25, count: 1 });
  });

  test("keeps unknown reasons in an Other bucket", () => {
    const sources = summarizePixelSources([{ reason: "mystery_reason", amount: 7, count: 1 }]);
    expect(sources).toEqual([{ key: "other", label: "Other", amount: 7, count: 1 }]);
  });

  test("sorts by absolute net so the biggest source comes first", () => {
    const sources = summarizePixelSources([
      { reason: "manual_grant", amount: 10, count: 1 },
      { reason: "shop_purchase", amount: -500, count: 1 },
      { reason: "project_approved", amount: 100, count: 1 },
    ]);
    expect(sources.map((s) => s.key)).toEqual(["shop", "projects", "staff"]);
  });
});

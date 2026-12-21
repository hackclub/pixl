import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const actions = readFileSync(join(import.meta.dir, "actions.tsx"), "utf8");
const pane = readFileSync(join(import.meta.dir, "orderPane.tsx"), "utf8");

describe("loadOrderDetail", () => {
  test("is a fulfiller-only guarded action, audited as fulfillment.viewOrder", () => {
    expect(actions).toContain('export const loadOrderDetail = guardedAction(\n  "fulfillment.viewOrder",\n  "fulfiller",');
  });

  test("takes { orderId } so the audit row targets order:<id>", () => {
    expect(actions).toContain("input: { orderId: number }");
  });

  test("renders through the shared pane, which gates buyer PII on canSeeBuyerDetails", () => {
    expect(actions).toContain("renderOrderPane(order, access");
    expect(pane).toContain("const canSee = canSeeBuyerDetails(order, access);");
    expect(pane).toContain("canSee ? buyerDetailsByUserId([order.user_id])");
  });
});

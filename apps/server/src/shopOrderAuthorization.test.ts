import { describe, expect, test } from "bun:test";
import type { TransactionSql } from "postgres";
import { canCreateShopOrder, lockPlayerShopOrders } from "./shopOrderAuthorization.js";

interface RecordedCall {
  text: string;
  values: unknown[];
}

// A postgres.js transaction is a tagged-template function, so a plain async tag
// captures the SQL text and the bound parameters separately - which is what
// these tests assert: the user id must travel as a bound parameter, never as
// interpolated SQL text.
function fakeTx(rows: unknown[]) {
  const calls: RecordedCall[] = [];
  const tx = (async (strings: readonly string[], ...values: unknown[]) => {
    calls.push({ text: strings.join("?"), values });
    return rows;
  }) as unknown as TransactionSql;
  return { tx, calls };
}

const USER = "123e4567-e89b-42d3-a456-426614174000";

describe("lockPlayerShopOrders", () => {
  test("calls lock_player_shop_orders with the id as a bound parameter", async () => {
    const { tx, calls } = fakeTx([]);
    await lockPlayerShopOrders(tx, USER);
    expect(calls).toHaveLength(1);
    expect(calls[0].text).toContain("lock_player_shop_orders(?)");
    expect(calls[0].text).not.toContain(USER);
    expect(calls[0].values).toEqual([USER]);
  });
});

describe("canCreateShopOrder", () => {
  test("returns true when the db function allows the order", async () => {
    const { tx, calls } = fakeTx([{ allowed: true }]);
    await expect(canCreateShopOrder(tx, USER)).resolves.toBe(true);
    expect(calls[0].text).toContain("can_create_shop_order(?)");
    expect(calls[0].text).not.toContain(USER);
    expect(calls[0].values).toEqual([USER]);
  });

  test("returns false when the db function rejects the order", async () => {
    const { tx } = fakeTx([{ allowed: false }]);
    await expect(canCreateShopOrder(tx, USER)).resolves.toBe(false);
  });

  test("a hostile id stays in the parameter list, not the SQL text", async () => {
    const evil = "x') select 1; --";
    const { tx, calls } = fakeTx([{ allowed: true }]);
    await canCreateShopOrder(tx, evil);
    expect(calls[0].text).not.toContain(evil);
    expect(calls[0].values).toEqual([evil]);
  });
});

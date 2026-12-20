import type { TransactionSql } from "postgres";

export async function lockPlayerShopOrders(tx: TransactionSql, userId: string): Promise<void> {
  await tx`select lock_player_shop_orders(${userId})`;
}

export async function canCreateShopOrder(tx: TransactionSql, userId: string): Promise<boolean> {
  const [row] = await tx<{ allowed: boolean }[]>`
    select can_create_shop_order(${userId}) as allowed
  `;
  return row.allowed;
}

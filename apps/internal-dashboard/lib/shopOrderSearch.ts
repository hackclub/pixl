import { sql } from "./pgCompat";
import { FUNDING_ORDER_PREFIX } from "./eligibility/policy";
import type { FulfillmentFilters } from "./fulfillmentFilters";

export interface OrderSearchOptions {
  claimedBySlack?: string;
  stages?: string[];
  viewerSlack?: string;
  allowPrivateNames?: boolean;
  offset?: number;
  filters?: FulfillmentFilters;
}

export async function searchShopOrders(
  status: string | undefined,
  search: string,
  limit: number,
  opts: OrderSearchOptions = {},
  client: typeof sql = sql,
) {
  const q = `%${search.trim()}%`;
  const stage = status ?? "";
  const owner = opts.claimedBySlack ?? "";
  const stages = opts.stages ?? [];
  const types = opts.filters?.type ?? [];
  const regions = opts.filters?.region ?? [];
  const flags = opts.filters?.flag ?? [];
  const claimers = opts.filters?.by ?? [];
  const wait = Number(opts.filters?.wait ?? 0);
  return client`select o.* from shop_orders o
    left join users u on u.id = o.user_id
    left join shop_items i on i.id = o.item_id
    where (${stage} = '' or (${stage} = 'flagged' and o.flagged_at is not null)
      or (${stage} <> 'flagged' and o.status = ${stage}))
      and (${owner} = '' or o.claimed_by_slack = ${owner})
      and (cardinality(${stages}::text[]) = 0 or o.status = any(${stages}::text[]))
      and (cardinality(${types}::text[]) = 0 or (case
        -- Same rule as isGrantOrder, plus project funding orders (no shop item).
        when o.is_grant is true then 'grants'
        when o.item_id is null and starts_with(o.item_name, ${FUNDING_ORDER_PREFIX}) then 'grants'
        when i.category = 'grants' and o.item_flow is true then 'other'
        else coalesce(i.category, 'other') end) = any(${types}::text[]))
      and (cardinality(${regions}::text[]) = 0 or i.region = any(${regions}::text[]))
      and (cardinality(${flags}::text[]) = 0
        or (${flags.includes("flagged")} and o.flagged_at is not null)
        or (${flags.includes("beacon")} and i.beacon_locked is true))
      and (cardinality(${claimers}::text[]) = 0 or o.claimed_by_slack = any(${claimers}::text[]))
      and (${wait}::int = 0 or o.created_at <= now() - make_interval(days => ${wait}::int))
      and (${search.trim()} = ''
        or o.item_name ilike ${q}
        or coalesce(o.option, '') ilike ${q}
        or coalesce(u.display_name, '') ilike ${q}
        or coalesce(u.slack_id, '') ilike ${q}
        or ((${opts.allowPrivateNames === true} or o.claimed_by_slack = ${opts.viewerSlack ?? ""})
          and coalesce(u.real_name, '') ilike ${q})
        or exists (
          select 1 from projects p where p.user_id = o.user_id
            and (p.name ilike ${q} or coalesce(p.repo_url, '') ilike ${q})
        )
      )
    order by o.created_at desc, o.id desc
    limit ${limit} offset ${opts.offset ?? 0}`;
}

// Everyone who has ever claimed an order, for the fulfiller filter.
export async function listOrderClaimers(client: typeof sql = sql): Promise<{ slack: string; name: string }[]> {
  const rows = await client`
    select claimed_by_slack as slack, max(claimed_by) as name from shop_orders
    where claimed_by_slack <> '' group by claimed_by_slack order by 2, 1`;
  return rows.map((r) => ({ slack: String(r.slack), name: String(r.name ?? "").trim() || `@${r.slack}` }));
}

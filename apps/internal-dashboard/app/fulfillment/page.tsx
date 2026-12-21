import Link from "next/link";
import { redirect } from "next/navigation";
import { requirePage } from "@/lib/guard";
import {
  listShopOrders,
  listFulfillers,
  listOrderUnfulfillments,
  buyerDetailsByUserId,
  buyerCountriesByUserId,
  fulfillerStatsBySlackId,
  shopEconomySummary,
  shopOrderStatusCounts,
  type ShopOrderRow,
  type BuyerDetails,
  type ShopEconomySummary,
} from "@/lib/db";
import { canOpenFulfillmentTab, canSeeBuyerDetails, isOwnOrder } from "@/lib/fulfillmentAccess";
import { evaluateOrders } from "@/lib/eligibility/evidence";
import type { EligibilityResult, EligibilityStatus } from "@/lib/eligibility/engine";
import {
  ELIGIBILITY_FILTERS,
  ELIGIBILITY_LABEL,
  SORT_KEYS,
  SORT_LABEL,
  VERIFICATION_FILTERS,
  VERIFICATION_LABEL,
  parseEligibilityFilter,
  parseSort,
  parseVerificationFilter,
  sortKeyValue,
  type SortKey,
} from "@/lib/eligibility/format";
import type { VerificationLabel } from "@/lib/eligibility/engine";
import { shipsProvider } from "@/lib/eligibility/ships";
import { ShipsSyncBar } from "./Funding";
import { getCachedEligibility, orderFingerprint, setCachedEligibility } from "@/lib/eligibilityListCache";
import { lastUpdated } from "@/lib/fulfillmentView";
import { addFulfillerAction, removeFulfillerAction } from "@/app/actions";
import { config } from "@/app/_generated/config";
import {
  ActionButton,
  ButtonLink,
  Card,
  CardHeader,
  CountBadge,
  EmptyRow,
  EmptyState,
  Flash,
  Field,
  Input,
  Icon,
  Mono,
  PageHeader,
  Table,
  TextLink,
  buttonClass,
  formatDate,
} from "@/app/_ui/ui";
import { SlackHandle } from "./SlackHandle";
import { OrderList } from "./OrderList";
import { OrderDetail } from "./OrderDetail";
import { OrderNavProvider, OrderPane } from "./OrderNav";

export const metadata = { title: "Fulfillment" };

export const dynamic = "force-dynamic";

const TAB_KEYS = ["pending", "claimed", "fulfilled", "cancelled", "flagged", "all", "leaderboard", "fulfillers"] as const;
type TabKey = (typeof TAB_KEYS)[number];

// The visible item pipeline is New -> Claimed -> Fulfilled. Legacy URLs from the
// old six-stage pipeline (and legacy row statuses) fold into those groups.
function normalizeTab(status: string | undefined): TabKey {
  if (status === "ordered" || status === "credited") return "claimed";
  if (status === "shipped" || status === "done") return "fulfilled";
  return TAB_KEYS.includes(status as TabKey) ? (status as TabKey) : "pending";
}

const CLAIMED_STAGES = ["claimed", "ordered", "credited"];
const FULFILLED_STAGES = ["done", "shipped"];

// Lifetime shop P&L, fulfilled orders only. Both sides are scoped to the same
// cohort (orders with an actual_cost_usd on file, i.e. credited or later), so
// it compares fulfilled against fulfilled. New/Ordered orders aren't counted.
function ShopEconomy({ economy }: { economy: ShopEconomySummary }) {
  const redeemedUsd = economy.totalPx * config.economy.pixelValueUsd;
  const net = redeemedUsd - economy.totalActualCostUsd;
  return (
    <div className="fw-menu-economy">
      <dl>
        <div><dt>Redeemed by players</dt><dd>{economy.totalPx.toLocaleString()} px</dd></div>
        <div><dt>Redeemed value</dt><dd>{"$"}{redeemedUsd.toFixed(2)}</dd></div>
        <div><dt>Spent fulfilling</dt><dd>{"$"}{economy.totalActualCostUsd.toFixed(2)}</dd></div>
        <div className="fw-menu-economy-net" data-positive={net >= 0}>
          <dt>Net of these orders</dt>
          <dd>{net >= 0 ? "+" : "-"}{"$"}{Math.abs(net).toFixed(2)}</dd>
        </div>
      </dl>
      <p className="hc-muted">Across {economy.ordersWithCost.toLocaleString()} orders with recorded costs; not overall program profit.</p>
    </div>
  );
}

// Who's actually fulfilling orders, ranked by lifetime fulfillment pixels
// earned rather than order count, so a few expensive or slow orders don't look
// like less work than a pile of easy ones.
async function FulfillmentLeaderboard() {
  const stats = await fulfillerStatsBySlackId();
  const rows = [...stats.entries()].sort((a, b) => b[1].pixelsEarned - a[1].pixelsEarned);
  return (
    <Card padding="flush">
      <CardHeader title="Leaderboard" icon="leader" count={rows.length} />
      <Table headers={["Fulfiller", "Orders fulfilled", "Pixels earned", "Last active"]}>
        {rows.length === 0 && <EmptyRow colSpan={4} title="No fulfillments yet" icon="package" />}
        {rows.map(([slack, s]) => (
          <tr key={slack}>
            <td>
              <TextLink href={`/fulfillers/${slack}`} className="font-bold">
                <SlackHandle id={slack} fallback={`@${slack}`} />
              </TextLink>
            </td>
            <td className="tabular-nums">{s.shipped}</td>
            <td className="tabular-nums font-bold">{s.pixelsEarned.toLocaleString()} px</td>
            <td className="hc-muted">{formatDate(s.lastActivity)}</td>
          </tr>
        ))}
      </Table>
    </Card>
  );
}

async function FulfillerManager() {
  const fulfillers = await listFulfillers();
  return (
    <Card padding="flush">
      <CardHeader title="Fulfillers" icon="person" count={fulfillers.length} />
      <div className="flex flex-col gap-3 px-4 py-4">
        <p className="hc-caption text-sm">
          Fulfillers (and owners) can claim orders and mark them credited or shipped. Marking an order done,
          reassigning it, and cancel &amp; refund stay owner-only.
        </p>
        <form action={addFulfillerAction} className="flex flex-wrap items-end gap-2">
          <Field label="Slack user ID" className="w-full max-w-60">
            <Input name="slackId" placeholder="U0..." className="font-mono" required />
          </Field>
          <ActionButton pendingLabel="Adding..." icon="member-add">
            Add fulfiller
          </ActionButton>
        </form>
      </div>
      <Table headers={["Fulfiller", "Slack ID", ""]}>
        {fulfillers.length === 0 && <EmptyRow colSpan={3} title="No fulfillers yet" icon="person" />}
        {fulfillers.map((f) => (
          <tr key={f.slack_user_id}>
            <td>
              <TextLink href={`/fulfillers/${f.slack_user_id}`} className="font-bold">
                <SlackHandle id={f.slack_user_id} fallback={`@${f.slack_user_id}`} />
              </TextLink>
            </td>
            <td>
              <Mono>{f.slack_user_id}</Mono>
            </td>
            <td className="text-right">
              <form action={removeFulfillerAction}>
                <input type="hidden" name="slackId" value={f.slack_user_id} />
                <ActionButton variant="danger" size="sm" pendingLabel="Removing...">
                  Remove
                </ActionButton>
              </form>
            </td>
          </tr>
        ))}
      </Table>
    </Card>
  );
}

export default async function FulfillmentPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; mine?: string; q?: string; order?: string; elig?: string; verify?: string; sort?: string; page?: string; error?: string }>;
}) {
  const access = await requirePage("fulfiller");
  const me = access.session.slackId;
  const { status, mine, q, order: orderParam, elig, verify, sort, page, error } = await searchParams;
  const pageNumber = Number(page ?? 1);
  const pageIndex = Number.isSafeInteger(pageNumber) && pageNumber > 0
    ? Math.min(pageNumber - 1, 10000) : 0;
  const pageSize = 200;
  const eligFilter = parseEligibilityFilter(elig);
  const verifyFilter = parseVerificationFilter(verify);
  const sortKey = parseSort(sort);
  const active: TabKey = normalizeTab(status);
  if (!canOpenFulfillmentTab(active, access)) redirect("/fulfillment");
  const keepMine = mine === "1";
  const query = (q ?? "").trim().slice(0, 100);
  const showingFulfillers = active === "fulfillers";
  const showingLeaderboard = active === "leaderboard";
  const showingQueue = !showingFulfillers && !showingLeaderboard;
  const mineOnly = keepMine && showingQueue;

  // "My queue" is a fixed cross-stage view, not a filter on the selected tab:
  // every order this fulfiller has claimed that isn't done yet. Filtering the
  // default New tab instead would always be empty, since claimed orders
  // move to their own stage.
  // The order list, the ships snapshot and the status counts are independent;
  // fetch them together instead of one after another.
  const [loaded, shipsView, counts] = await Promise.all([
    !showingQueue
      ? Promise.resolve([] as ShopOrderRow[])
      : listShopOrders(
          mineOnly ? undefined : active === "all" ? undefined : active === "claimed" || active === "fulfilled" ? undefined : active,
          pageSize + 1,
          {
            ...(mineOnly
              ? { claimedBySlack: me, stages: CLAIMED_STAGES }
              : active === "claimed"
                ? { stages: CLAIMED_STAGES }
                : active === "fulfilled"
                  ? { stages: FULFILLED_STAGES }
                  : {}),
            search: query,
            offset: pageIndex * pageSize,
            viewerSlack: me,
            allowPrivateNames: access.isOwner,
          },
        ),
    showingQueue ? shipsProvider().get() : Promise.resolve(null),
    showingQueue ? shopOrderStatusCounts() : Promise.resolve(null),
  ]);
  const hasNext = loaded.length > pageSize;
  if (hasNext) loaded.pop();

  const nameFor = (o: ShopOrderRow) => (canSeeBuyerDetails(o, access) ? o.player_name : o.player_display_name);
  // List badges come from a 30 s per-order memo, so selecting an order (a
  // full server render) only re-evaluates orders that changed or expired
  // instead of every listed player's funding on each click.
  const eligibility = new Map<number, EligibilityResult>();
  const evaluatedNow = new Set<number>();
  if (showingQueue && loaded.length > 0) {
    const misses: ShopOrderRow[] = [];
    for (const o of loaded) {
      const hit = getCachedEligibility(Number(o.id), orderFingerprint(o, lastUpdated(o)));
      if (hit) eligibility.set(Number(o.id), hit);
      else misses.push(o);
    }
    if (misses.length > 0) {
      try {
        const fresh = await evaluateOrders(misses, { liveAirtable: true, ships: shipsView ?? undefined });
        for (const o of misses) {
          const r = fresh.get(Number(o.id));
          if (!r) continue;
          eligibility.set(Number(o.id), r);
          evaluatedNow.add(Number(o.id));
          setCachedEligibility(Number(o.id), orderFingerprint(o, lastUpdated(o)), r);
        }
      } catch (e) {
        console.error("fulfillment eligibility", (e as Error).message);
      }
    }
  }
  const searched = loaded;
  const filtered = searched
    .filter((o) => !eligFilter || (eligibility.get(Number(o.id))?.status ?? "unverified") === eligFilter)
    .filter((o) => !verifyFilter || eligibility.get(Number(o.id))?.verification === verifyFilter);
  const orders =
    sortKey === "newest"
      ? filtered
      : [...filtered].sort(
          (a, b) =>
            sortKeyValue(eligibility.get(Number(b.id)), sortKey) - sortKeyValue(eligibility.get(Number(a.id)), sortKey),
        );

  const requestedId = Number(orderParam);
  const selected = orders.find((o) => Number(o.id) === requestedId) ?? orders[0] ?? null;
  const explicitSelection = selected !== null && Number(selected.id) === requestedId;

  // The selected order drives the action buttons, so it never relies on the
  // list memo: evaluate it fresh unless the batch above just did.
  const refreshSelected = async () => {
    if (!selected || evaluatedNow.has(Number(selected.id))) return;
    try {
      const fresh = await evaluateOrders([selected], { liveAirtable: true, ships: shipsView ?? undefined });
      for (const [id, r] of fresh) {
        eligibility.set(id, r);
        setCachedEligibility(id, orderFingerprint(selected, lastUpdated(selected)), r);
      }
    } catch (e) {
      console.error("fulfillment eligibility (selected)", (e as Error).message);
    }
  };

  // Buyer PII is decrypted only for the selected order, gated by canSeeBuyerDetails.
  // These reads (and the selected order's fresh eligibility) are independent; run them together.
  const selectedCanSee = selected ? canSeeBuyerDetails(selected, access) : false;
  const [buyerDetails, buyerCountries, history, economy] = await Promise.all([
    selected && selectedCanSee ? buyerDetailsByUserId([selected.user_id]) : Promise.resolve(new Map<string, BuyerDetails>()),
    selected && !selectedCanSee ? buyerCountriesByUserId([selected.user_id]) : Promise.resolve(new Map<string, string>()),
    selected ? listOrderUnfulfillments(Number(selected.id)) : Promise.resolve([]),
    // Owner-only: a financial rollup, not something a fulfiller needs to do the job.
    access.isOwner ? shopEconomySummary() : Promise.resolve(null),
    refreshSelected(),
  ]);

  const pipelineStages = counts ? [
    { key: "pending" as const, label: "New", count: counts.pending },
    { key: "claimed" as const, label: "Claimed", count: counts.claimed + counts.ordered + counts.credited },
    { key: "fulfilled" as const, label: "Fulfilled", count: counts.done + counts.shipped },
    { key: "cancelled" as const, label: "Cancelled", count: counts.cancelled },
  ] : [];

  const tabs: { key: TabKey; label: string; count?: number }[] = [
    { key: "pending", label: "New", count: counts?.pending },
    { key: "claimed", label: "Claimed", count: counts ? counts.claimed + counts.ordered + counts.credited : undefined },
    { key: "fulfilled", label: "Fulfilled", count: counts ? counts.done + counts.shipped : undefined },
    { key: "cancelled", label: "Cancelled", count: counts?.cancelled },
    { key: "flagged", label: "Over budget", count: counts?.flagged },
    { key: "all", label: "All", count: counts?.all },
  ];

  const hrefFor = (next: {
    status?: TabKey;
    mine?: boolean;
    q?: string;
    order?: number;
    elig?: EligibilityStatus | null;
    verify?: VerificationLabel | null;
    sort?: SortKey;
    page?: number;
  }) => {
    const params = new URLSearchParams();
    const st = next.status ?? active;
    if (st !== "pending") params.set("status", st);
    if (next.mine ?? keepMine) params.set("mine", "1");
    const qv = next.q ?? query;
    if (qv) params.set("q", qv);
    const ev = next.elig === undefined ? eligFilter : next.elig;
    if (ev) params.set("elig", ev);
    const vv = next.verify === undefined ? verifyFilter : next.verify;
    if (vv) params.set("verify", vv);
    const sv = next.sort ?? sortKey;
    if (sv !== "newest") params.set("sort", sv);
    if (next.order !== undefined) params.set("order", String(next.order));
    const pn = next.page ?? (next.order !== undefined ? pageIndex + 1 : 1);
    if (pn > 1) params.set("page", String(pn));
    const qs = params.toString();
    return qs ? `/fulfillment?${qs}` : "/fulfillment";
  };

  const emptyTitle = query
    ? `No requests match "${query}"`
    : verifyFilter
      ? `No "${VERIFICATION_LABEL[verifyFilter].toLowerCase()}" orders in this view`
    : eligFilter
      ? `No ${ELIGIBILITY_LABEL[eligFilter].toLowerCase()} orders in this view`
      : mineOnly
      ? "Nothing in your queue"
      : active === "pending"
        ? "No orders waiting to be claimed"
        : active === "claimed"
          ? "Nothing claimed right now"
          : active === "fulfilled"
            ? "No fulfilled orders yet"
            : active === "flagged"
              ? "Nothing over budget right now"
              : "Nothing here yet";

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={mineOnly ? "My queue" : "Fulfillment"}
        description="Find what needs attention, source within budget, and track each request through delivery."
        actions={
          <div className="fw-header-actions">
            {showingQueue ? (
              <ButtonLink href={hrefFor({ mine: !mineOnly })} variant={mineOnly ? "primary" : "outline"} size="sm" icon="list">
                {mineOnly ? "Back to all orders" : "My queue"}
              </ButtonLink>
            ) : (
              <ButtonLink href={hrefFor({ status: "pending" })} variant="primary" size="sm" icon="list">
                Back to requests
              </ButtonLink>
            )}
            {!showingLeaderboard && (
              <ButtonLink href={hrefFor({ status: "leaderboard" })} variant="outline" size="sm" icon="leader">
                Leaderboard
              </ButtonLink>
            )}
            <ButtonLink href="/fulfillment/airbridge-preview" variant="outline" size="sm" icon="analytics">
              Airbridge preview
            </ButtonLink>
            {access.isOwner && !showingFulfillers && (
              <ButtonLink href="/fulfillment/grants" variant="outline" size="sm" icon="cloud-download">
                Grant CSV
              </ButtonLink>
            )}
            {access.isOwner && !showingFulfillers && (
              <ButtonLink href={hrefFor({ status: "fulfillers" })} variant="outline" size="sm" icon="person">
                Fulfillers
              </ButtonLink>
            )}

            <span className="fw-header-divider" aria-hidden="true" />
            {shipsView && (
              <details className="fw-header-menu" name="fulfillment-tools">
                <summary className={buttonClass("outline", "sm") + " fw-header-menu-trigger"}>
                  <span
                    className="fw-header-sync-dot"
                    data-state={!shipsView.snapshot || shipsView.error ? "down" : shipsView.fresh ? "ok" : "stale"}
                    aria-hidden="true"
                  />
                  {shipsView.snapshot?.source === "airbridge" ? "Unified" : "Ships"}
                  <span className="fw-header-menu-sub">
                    {shipsView.snapshot && shipsView.fresh && !shipsView.error ? "synced" : shipsView.snapshot ? "stale" : "unavailable"}
                  </span>
                  <span className="fw-header-chevron" aria-hidden="true">⌄</span>
                </summary>
                <div className="fw-header-menu-popover" role="group" aria-label="Approval verification">
                  <p className="fw-header-menu-title">Approval verification</p>
                  <ShipsSyncBar view={shipsView} compact />
                </div>
              </details>
            )}
            <details className="fw-header-menu" name="fulfillment-tools">
              <summary className={buttonClass("outline", "sm") + " fw-header-menu-trigger"}>
                <Icon glyph="payment" size={16} />
                Budget rules
                <span className="fw-header-chevron" aria-hidden="true">⌄</span>
              </summary>
              <div className="fw-header-menu-popover" role="group" aria-label="Spending guide">
                <p className="fw-header-menu-title">Spending guide</p>
                <p className="fw-header-rate">{"$"}{config.economy.pixelValueUsd.toFixed(2)} per pixel</p>
                <p>Each order has a budget equal to its pixel price multiplied by this rate.</p>
                <p>Buy at or below that amount. If the lowest available price is higher, <strong>do not order</strong>: flag the order with the vendor and price for an owner.</p>
              </div>
            </details>
            {economy && (
              <details className="fw-header-menu" name="fulfillment-tools">
                <summary className={buttonClass("outline", "sm") + " fw-header-menu-trigger"}>
                  <Icon glyph="analytics" size={16} />
                  Shop economy
                  <span className="fw-header-chevron" aria-hidden="true">⌄</span>
                </summary>
                <div className="fw-header-menu-popover" role="group" aria-label="Shop economy">
                  <p className="fw-header-menu-title">Shop economy</p>
                  <ShopEconomy economy={economy} />
                </div>
              </details>
            )}
          </div>
        }
      />

      {showingQueue && counts && !mineOnly && (
        <section className="fw-pipeline" aria-label="Fulfillment pipeline">
          <div className="fw-pipeline-heading">
            <div>
              <p className="fw-pipeline-eyebrow">ORDER WORKFLOW</p>
              <h2 className="hc-heading text-lg">Fulfillment at a glance</h2>
              <p className="hc-caption text-xs">All {counts.all.toLocaleString()} orders, not just this page or filter.</p>
            </div>
            <Link
              href={hrefFor({ status: "flagged", q: "", elig: null, verify: null, sort: "newest" })}
              className="fw-pipeline-flags"
            >
              Over budget <strong>{counts.flagged.toLocaleString()}</strong>
            </Link>
          </div>
          <nav className="fw-pipeline-stages" aria-label="Jump to an order stage">
            {pipelineStages.map((stage) => (
              <Link
                key={stage.key}
                href={hrefFor({ status: stage.key, q: "", elig: null, verify: null, sort: "newest" })}
                className="fw-pipeline-stage"
                data-stage={stage.key}
                aria-current={active === stage.key ? "page" : undefined}
              >
                <span>{stage.label}</span>
                <strong className="tabular-nums">{stage.count.toLocaleString()}</strong>
              </Link>
            ))}
          </nav>
          <div className="fw-pipeline-track" role="img" aria-label="Distribution of all orders by fulfillment stage">
            {pipelineStages.map((stage) => stage.count > 0 ? (
              <span
                key={stage.key}
                data-stage={stage.key}
                style={{ width: `${(stage.count / Math.max(1, counts.all)) * 100}%` }}
                title={`${stage.label}: ${stage.count}`}
              />
            ) : null)}
          </div>
          <p className="fw-pipeline-note">
            Select a stage to work on its orders. The over-budget queue is a flag, not an additional stage.
          </p>
        </section>
      )}

      {showingFulfillers ? (
        <FulfillerManager />
      ) : showingLeaderboard ? (
        <FulfillmentLeaderboard />
      ) : (
        <OrderNavProvider className="fw-grid" explicit={explicitSelection}>
          <section className="fw-list" aria-label="Requests">
            <div className="fw-list-head">
              <div className="fw-list-heading">
                <h2 className="hc-heading text-lg">Requests</h2>
                <span className="hc-muted text-xs">{orders.length.toLocaleString()} shown{hasNext ? " on this page" : ""}</span>
              </div>
              <div className="fw-list-tools">
                <form action="/fulfillment" method="get" role="search" className="fw-search">
                  {active !== "pending" && <input type="hidden" name="status" value={active} />}
                  {mineOnly && <input type="hidden" name="mine" value="1" />}
                  {eligFilter && <input type="hidden" name="elig" value={eligFilter} />}
                  {verifyFilter && <input type="hidden" name="verify" value={verifyFilter} />}
                  {sortKey !== "newest" && <input type="hidden" name="sort" value={sortKey} />}
                  <Input name="q" type="search" defaultValue={query} maxLength={100} placeholder="Search requests..." aria-label="Search requests" />
                  <button type="submit" className={buttonClass("outline", "sm")} aria-label="Search requests" title="Search requests">
                    <Icon glyph="search" size={17} />
                  </button>
                </form>
                {showingQueue && (
                  <div className="fw-filters-shell">
                    <details className="fw-filters">
                      <summary className="fw-filter-toggle">
                        <Icon glyph="settings" size={16} />
                        <span>Filters</span>
                        {(Number(Boolean(eligFilter)) + Number(Boolean(verifyFilter)) + Number(sortKey !== "newest")) > 0 && (
                          <span className="fw-filter-count">
                            {Number(Boolean(eligFilter)) + Number(Boolean(verifyFilter)) + Number(sortKey !== "newest")} active
                          </span>
                        )}
                      </summary>
                      <div className="fw-filter-body">
                        <div className="fw-filter-group">
                          <div className="fw-filter-group-title">
                            <strong>Funding</strong>
                            <span>Does the player have enough verified budget?</span>
                          </div>
                          <nav className="fw-chips" aria-label="Filter by funding">
                            <Link href={hrefFor({ elig: null, order: undefined })} className="fw-chip" aria-current={eligFilter ? undefined : "page"}>
                              All
                            </Link>
                            {ELIGIBILITY_FILTERS.map((f) => (
                              <Link
                                key={f}
                                href={hrefFor({ elig: f, order: undefined })}
                                className="fw-chip"
                                aria-current={f === eligFilter ? "page" : undefined}
                              >
                                {ELIGIBILITY_LABEL[f]}
                              </Link>
                            ))}
                          </nav>
                        </div>
                        <div className="fw-filter-group">
                          <div className="fw-filter-group-title">
                            <strong>Ships verification</strong>
                            <span>Is the player's project approval confirmed?</span>
                          </div>
                          <nav className="fw-chips" aria-label="Filter by verification">
                            <Link href={hrefFor({ verify: null, order: undefined })} className="fw-chip" aria-current={verifyFilter ? undefined : "page"}>
                              All
                            </Link>
                            {VERIFICATION_FILTERS.map((f) => (
                              <Link
                                key={f}
                                href={hrefFor({ verify: f, order: undefined })}
                                className="fw-chip"
                                aria-current={f === verifyFilter ? "page" : undefined}
                              >
                                {VERIFICATION_LABEL[f]}
                              </Link>
                            ))}
                          </nav>
                        </div>
                        <div className="fw-filter-group">
                          <div className="fw-filter-group-title">
                            <strong>Sort requests</strong>
                            <span>Choose which requests appear first</span>
                          </div>
                          <nav className="fw-chips" aria-label="Sort">
                            {SORT_KEYS.map((k) => (
                              <Link
                                key={k}
                                href={hrefFor({ sort: k, order: undefined })}
                                className="fw-chip"
                                aria-current={k === sortKey ? "page" : undefined}
                              >
                                {SORT_LABEL[k]}
                              </Link>
                            ))}
                          </nav>
                        </div>
                        {(eligFilter || verifyFilter || sortKey !== "newest") && (
                          <Link className="fw-filter-reset" href={hrefFor({ elig: null, verify: null, sort: "newest", order: undefined })}>
                            Clear extra filters
                          </Link>
                        )}
                      </div>
                    </details>
                  </div>
                )}
              </div>
            </div>
            {orders.length === 0 ? (
              <EmptyState title={emptyTitle} icon="package" />
            ) : (
              <OrderList
                orders={orders}
                selectedId={selected?.id ?? null}
                hrefFor={(id) => hrefFor({ order: id })}
                nameFor={nameFor}
                now={Date.now()}
                eligibility={eligibility}
              />
            )}
            {(hasNext || pageIndex > 0) && (
              <div className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                <span className="hc-muted">Page {pageIndex + 1}</span>
                <div className="flex gap-2">
                  {pageIndex > 0 && <Link href={hrefFor({ page: pageIndex })} className={buttonClass("outline")}>Previous</Link>}
                  {hasNext && <Link href={hrefFor({ page: pageIndex + 2 })} className={buttonClass("outline")}>Next</Link>}
                </div>
              </div>
            )}
          </section>
          <OrderPane>
            <Flash error={error?.slice(0, 300)} />
            {selected ? (
              <OrderDetail
                key={selected.id}
                order={selected}
                buyer={selectedCanSee ? buyerDetails.get(selected.user_id) : undefined}
                country={selectedCanSee ? undefined : (buyerCountries.get(selected.user_id) ?? "")}
                requesterName={nameFor(selected)}
                ownOrder={isOwnOrder(selected, me, access.isOwner)}
                mine={selected.claimed_by_slack === me}
                canManage={access.isOwner}
                eligibility={eligibility.get(Number(selected.id)) ?? null}
                history={history}
              />
            ) : (
              <EmptyState title="No request selected" icon="package" />
            )}
          </OrderPane>
        </OrderNavProvider>
      )}
    </div>
  );
}

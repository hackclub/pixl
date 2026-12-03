import { Suspense } from "react";
import { notFound } from "next/navigation";
import { requirePage } from "@/lib/guard";
import {
  banIsActive,
  getPlayer,
  listReportsAgainst,
  listShopOrdersForUser,
  pixelSourcesForUser,
  playerLabel,
  type ProjectRow,
  type ShopOrderRow,
} from "@/lib/db";
import { airtableRecordUrl, fetchSubmissionStates, type SubmissionLookup } from "@/lib/airtable";
import { evaluateOrders } from "@/lib/eligibility/evidence";
import type { EligibilityResult } from "@/lib/eligibility/engine";
import { ELIGIBILITY_HINT, ELIGIBILITY_SHORT, ELIGIBILITY_TONE } from "@/lib/eligibility/format";
import { isGrantOrder } from "@/lib/fulfillmentGrant";
import {
  ACTIVITY_FILTERS,
  ACTIVITY_FILTER_LABEL,
  modActionDisplay,
  parseActivityFilter,
  type ActivityFilter,
} from "@/lib/modActionMeta";
import { summarizePixelSources } from "@/lib/pixelSources";
import { STAGE_LABEL, STAGE_TONE } from "@/app/fulfillment/shared";
import { slackDmLink, slackHandle } from "@/lib/slack";
import { isSafeUrl } from "@/lib/safeUrl";
import {
  BanForm,
  DeleteAccountForm,
  EditInfoForm,
  LiftBanForm,
  NotifyForm,
  ResetPositionForm,
  WarnForm,
} from "@/app/_components/Moderate";
import {
  Badge,
  ButtonLink,
  Card,
  CardHeader,
  Details,
  EmptyRow,
  EmptyState,
  Flash,
  LinkTabs,
  Mono,
  Muted,
  PageHeader,
  Stat,
  StatGrid,
  StatusBadge,
  Table,
  TextLink,
  formatDate,
  formatDateTime,
} from "@/app/_ui/ui";
import { PixelAdjustForm } from "@/app/_components/PixelAdjustForm";
import { PixelTransferForm } from "@/app/_components/PixelTransferForm";

export const metadata = { title: "Player" };

export const dynamic = "force-dynamic";

const ROW = "border-b border-[var(--border)] px-4 py-3 last:border-b-0";

function fmt(n: number): string {
  return Math.abs(n - Math.round(n)) < 0.05 ? String(Math.round(n)) : n.toFixed(1);
}

// Streams in after the page renders, so a slow Slack never holds it.
async function SlackHandle({ id }: { id: string | null | undefined }) {
  const handle = await slackHandle(id);
  return handle ? <>{handle}, </> : null;
}

// Per-order funding state is the expensive part of the orders card (project
// evidence + a live Unified check), so each cell streams in behind Suspense
// while the order list itself renders immediately.
async function OrderFunding({
  orderId,
  funding,
}: {
  orderId: number;
  funding: Promise<Map<number, EligibilityResult>>;
}) {
  const result = (await funding).get(orderId);
  if (!result) return <Muted>-</Muted>;
  return (
    <span title={`${ELIGIBILITY_HINT[result.status]}. ${result.verificationSummary}`}>
      <Badge tone={ELIGIBILITY_TONE[result.status]} outline>
        {ELIGIBILITY_SHORT[result.status]}
      </Badge>
    </span>
  );
}

function OrderDelivery({ order }: { order: ShopOrderRow }) {
  if (order.status === "cancelled") return <Muted>Refunded</Muted>;
  if (isGrantOrder(order)) {
    if (order.status !== "done" || !isSafeUrl(order.hcb_link)) return <Muted>-</Muted>;
    return (
      <TextLink href={order.hcb_link} external>
        HCB grant
      </TextLink>
    );
  }
  if ((order.status === "shipped" || order.status === "done") && order.tracking) {
    return <Mono>{order.tracking}</Mono>;
  }
  return <Muted>-</Muted>;
}

function OrdersCard({
  orders,
  funding,
  fulfillmentHref,
}: {
  orders: ShopOrderRow[];
  funding: Promise<Map<number, EligibilityResult>>;
  fulfillmentHref: string;
}) {
  return (
    <Card padding="flush">
      <CardHeader
        title="Shop orders"
        icon="package"
        count={orders.length}
        action={
          <ButtonLink href={fulfillmentHref} variant="ghost" size="sm" icon="package">
            Fulfillment
          </ButtonLink>
        }
      />
      {orders.length === 0 ? (
        <EmptyState title="No shop orders yet" icon="package" />
      ) : (
        <Table headers={["Item", "Status", "Funding", "Pixels", "Placed", "Delivery"]}>
          {orders.map((o) => (
            <tr key={o.id}>
              <td>
                <TextLink href={`${fulfillmentHref}&order=${o.id}`} className="font-bold">
                  {o.quantity > 1 ? `${o.quantity}x ` : ""}
                  {o.item_name || "(item removed)"}
                </TextLink>
                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                  <Muted className="text-xs">#{o.id}</Muted>
                  {o.option && <Muted className="text-xs">{o.option}</Muted>}
                  {isGrantOrder(o) && (
                    <Badge tone="cyan" outline>
                      Grant
                    </Badge>
                  )}
                  {o.item_beacon_locked && (
                    <Badge tone="yellow" outline>
                      Beacon
                    </Badge>
                  )}
                </div>
              </td>
              <td>
                <Badge tone={STAGE_TONE[o.status] ?? "neutral"}>{STAGE_LABEL[o.status] ?? o.status}</Badge>
                {o.flagged_at && (
                  <div className="mt-1">
                    <Badge tone="danger" outline>
                      Over budget
                    </Badge>
                  </div>
                )}
              </td>
              <td>
                {o.status === "cancelled" ? (
                  <Muted>-</Muted>
                ) : (
                  <Suspense fallback={<Muted>...</Muted>}>
                    <OrderFunding orderId={o.id} funding={funding} />
                  </Suspense>
                )}
              </td>
              <td className="tabular-nums">{o.price.toLocaleString()} px</td>
              <td className="whitespace-nowrap">{formatDate(o.created_at)}</td>
              <td>
                <OrderDelivery order={o} />
              </td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

// Whether the project's staging record has actually been forwarded to Hack
// Club's Unified YSWS database. A project only has a record here after it was
// pushed to the Airtable staging base (see sendProjectToAirtable).
async function ProjectUnifiedStatus({
  recordId,
  lookup,
}: {
  recordId: string;
  lookup: Promise<Map<string, SubmissionLookup>>;
}) {
  const result = (await lookup).get(recordId);
  const stagingUrl = airtableRecordUrl(recordId);
  if (result?.kind === "found") {
    return (
      <span className="inline-flex flex-wrap items-center gap-1.5">
        <Badge tone={result.info.submitted ? "success" : "info"} outline>
          {result.info.submitted ? "In Unified" : "Not in Unified"}
        </Badge>
        {stagingUrl && (
          <TextLink href={stagingUrl} external className="text-xs">
            Airtable
          </TextLink>
        )}
      </span>
    );
  }
  if (result?.kind === "missing") {
    return (
      <Badge tone="warning" outline>
        Airtable record missing
      </Badge>
    );
  }
  const error = result && result.kind === "error" ? result.error : "Unified status unavailable";
  return (
    <span title={error}>
      <Badge tone="warning" outline>
        Unified status unavailable
      </Badge>
    </span>
  );
}

function ProjectUnifiedBadge({
  project,
  lookup,
}: {
  project: ProjectRow;
  lookup: Promise<Map<string, SubmissionLookup>>;
}) {
  if (project.airtable_record_id) {
    return (
      <Suspense
        fallback={
          <Badge tone="neutral" outline>
            Checking Unified...
          </Badge>
        }
      >
        <ProjectUnifiedStatus recordId={project.airtable_record_id} lookup={lookup} />
      </Suspense>
    );
  }
  if (project.status === "approved") {
    return (
      <Badge tone="warning" outline>
        Not sent to Airtable
      </Badge>
    );
  }
  return null;
}

export default async function PlayerPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; adjusted?: string; transferred?: string; log?: string }>;
}) {
  const access = await requirePage("owner");
  // Every player action (warn, ban, notify, edit, delete) is owner-only.
  const owner = access.isOwner;
  const { id } = await params;
  const { error, adjusted, transferred, log } = await searchParams;
  const [data, orders, pixelSourceRows, reports] = await Promise.all([
    getPlayer(id),
    listShopOrdersForUser(id),
    owner ? pixelSourcesForUser(id) : Promise.resolve([]),
    owner ? listReportsAgainst(id) : Promise.resolve([]),
  ]);
  if (!data) notFound();
  const { user, states, projects, violations, bans, actions } = data;
  const activeBan = bans.find(banIsActive) ?? null;
  const openReports = reports.filter((r) => r.status === "open").length;
  const label = playerLabel(user, user.id);
  const pixelSources = summarizePixelSources(pixelSourceRows);
  const pixelMovements = pixelSources.reduce((sum, source) => sum + source.count, 0);
  const logFilter = parseActivityFilter(log);
  const logEntries = actions.map((action) => ({ action, display: modActionDisplay(action.action, action.actor) }));
  const filteredLog = logFilter === "all"
    ? logEntries
    : logEntries.filter((entry) => entry.display.category === logFilter);
  const openOrders = orders.filter(
    (o) => o.status !== "done" && o.status !== "shipped" && o.status !== "cancelled",
  ).length;
  // Started now, awaited inside Suspense boundaries below.
  const fundingOrders = orders.filter((o) => o.status !== "cancelled");
  const funding = fundingOrders.length
    ? evaluateOrders(fundingOrders, { liveAirtable: true }).catch((e) => {
        console.error("player orders eligibility", (e as Error).message);
        return new Map<number, EligibilityResult>();
      })
    : Promise.resolve(new Map<number, EligibilityResult>());
  const unifiedLookup = fetchSubmissionStates(
    projects
      .map((p) => p.airtable_record_id)
      .filter((recordId): recordId is string => recordId !== null),
  ).catch((e) => {
    console.error("player unified lookup", (e as Error).message);
    return new Map<string, SubmissionLookup>();
  });
  const fulfillmentHref = user.slack_id
    ? `/fulfillment?status=all&q=${encodeURIComponent(user.slack_id)}`
    : "/fulfillment?status=all";
  const logHref = (key: ActivityFilter) => {
    const params = new URLSearchParams();
    if (error) params.set("error", error);
    if (adjusted) params.set("adjusted", adjusted);
    if (transferred) params.set("transferred", transferred);
    if (key !== "all") params.set("log", key);
    const query = params.toString();
    return query ? `/players/${user.id}?${query}` : `/players/${user.id}`;
  };
  const logTabs = ACTIVITY_FILTERS.map((key) => ({
    key,
    label: ACTIVITY_FILTER_LABEL[key],
    href: logHref(key),
    count: key === "all"
      ? logEntries.length
      : logEntries.filter((entry) => entry.display.category === key).length,
  }));

  const pixels = Math.round((Number(user.pixels) || 0) * 100) / 100;
  const approvedHours =
    Math.round(
      projects.filter((p) => p.status === "approved").reduce((s, p) => s + (Number(p.approved_hours) || 0), 0) * 10,
    ) / 10;

  return (
    <div className="flex flex-col gap-6">
      <div>
        <ButtonLink href="/players" variant="ghost" size="sm" icon="view-back">
          Players
        </ButtonLink>
      </div>

      <PageHeader
        title={
          <>
            <span className="break-words">{label}</span>
            {activeBan && (
              <Badge tone="danger" icon="private">
                Banned {activeBan.expires_at ? `until ${formatDate(activeBan.expires_at)}` : "forever"}
              </Badge>
            )}
          </>
        }
        description={
          <>
            {user.real_name && user.display_name && user.real_name !== user.display_name && (
              <>In-game: {user.display_name}. </>
            )}
            <Suspense fallback={null}>
              <SlackHandle id={user.slack_id} />
            </Suspense>
            {user.slack_id ? <Mono>{user.slack_id}</Mono> : <span>no Slack id, can&apos;t DM</span>}, joined{" "}
            {formatDate(user.created_at)}
          </>
        }
        actions={
          user.slack_id ? (
            <ButtonLink href={slackDmLink(user.slack_id)} external variant="outline" size="sm" icon="slack-fill">
              Message on Slack
            </ButtonLink>
          ) : undefined
        }
      />

      <Flash error={error} ok={adjusted ? "Balance adjusted. It's in the pixel log." : transferred} />

      <StatGrid>
        <Stat label="Pixels" value={fmt(pixels)} icon="purse-fill" tone="warning" href={`/pixels?user=${user.id}`} />
        <Stat label="Approved hours" value={`${fmt(approvedHours)}h`} icon="clock" />
        <Stat label="Projects" value={projects.length} icon="rep" />
        <Stat
          label="Shop orders"
          value={orders.length}
          icon="package"
          tone={openOrders > 0 ? "warning" : undefined}
          hint={openOrders > 0 ? `${openOrders} open` : undefined}
        />
        <Stat label="Violations" value={violations.length} icon="important" tone={violations.length > 0 ? "warning" : undefined} />
        {owner && (
          <Stat
            label="Reports"
            value={reports.length}
            icon="flag-fill"
            tone={openReports > 0 ? "danger" : undefined}
            href="/reports"
            hint={openReports > 0 ? `${openReports} open` : undefined}
          />
        )}
      </StatGrid>

      {owner && (
        <Card>
          <CardHeader
            title="Pixels"
            icon="purse-fill"
            action={
              <ButtonLink href={`/pixels?user=${user.id}`} variant="ghost" size="sm" icon="history">
                Pixel log
              </ButtonLink>
            }
          />
          <p className="hc-caption mb-4 text-sm">
            {label} has <strong>{fmt(pixels)} pixels</strong>. Adjustments and player-to-player transfers are written
            to the pixel log with a reason, and both sides are notified.
          </p>
          <div className="flex flex-col gap-3">
            <PixelAdjustForm player={{ id: user.id, name: label }} back={`/players/${user.id}`} />
            <PixelTransferForm
              key={pixels}
              player={{ id: user.id, name: label }}
              balance={pixels}
              back={`/players/${user.id}`}
            />
          </div>
        </Card>
      )}

      {owner && pixelSources.length > 0 && (
        <Card padding="flush">
          <CardHeader title="Pixel sources" icon="pie-chart" />
          <p className="px-4 pt-4 pb-3 text-sm hc-muted">
            Net movements across {pixelMovements.toLocaleString()} ledger{" "}
            {pixelMovements === 1 ? "entry" : "entries"}. Current balance: <strong>{fmt(pixels)} px</strong>.
          </p>
          <Table headers={["Source", "Net", "Movements"]}>
            {pixelSources.map((source) => (
              <tr key={source.key}>
                <td className="font-bold">{source.label}</td>
                <td>
                  <span
                    className="font-bold tabular-nums"
                    style={{ color: source.amount >= 0 ? "var(--hc-green)" : "var(--hc-red)" }}
                  >
                    {source.amount >= 0 ? "+" : "-"}
                    {fmt(Math.abs(source.amount))} px
                  </span>
                </td>
                <td className="tabular-nums hc-muted">{source.count.toLocaleString()}</td>
              </tr>
            ))}
          </Table>
        </Card>
      )}

      {owner && (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader title="Moderate" icon="admin-badge" />
            <div className="flex flex-col gap-3">
              <WarnForm userId={user.id} />
              <BanForm userId={user.id} isBanned={!!activeBan} />
              {activeBan && <LiftBanForm userId={user.id} />}
              <NotifyForm userId={user.id} />
              <div>
                <ResetPositionForm userId={user.id} />
              </div>
            </div>
          </Card>

          <div className="flex flex-col gap-6">
            <Card>
              <CardHeader title="Player info" icon="person-card" />
              <EditInfoForm
                userId={user.id}
                displayName={user.display_name}
                realName={user.real_name}
                email={user.email ?? ""}
              />
            </Card>
            <Card>
              <CardHeader title="Danger zone" icon="delete" />
              <p className="hc-caption mb-3 text-sm">
                For data removal requests: erases the account and everything we hold about them, including chat,
                tickets, Pixo&apos;s memory and their Airtable records. This can&apos;t be undone.
              </p>
              <DeleteAccountForm userId={user.id} />
            </Card>
          </div>
        </div>
      )}

      <Card padding="flush">
        <CardHeader title="Projects" icon="rep" count={projects.length} />
        {projects.length === 0 ? (
          <EmptyState title="No projects yet" icon="rep" />
        ) : (
          <ul>
            {projects.map((p) => (
              <li key={p.id} className={ROW}>
                <div className="flex flex-wrap items-center gap-2">
                  <TextLink href={`/projects/${p.id}`} className="font-bold">
                    {p.name}
                  </TextLink>
                  <StatusBadge status={p.status} />
                  {p.status === "approved" && p.approved_hours != null && (
                    <Badge tone="warning">{fmt(Number(p.approved_hours))}h credited</Badge>
                  )}
                  <ProjectUnifiedBadge project={p} lookup={unifiedLookup} />
                </div>
                {p.description && <div className="mt-1 break-words text-sm hc-muted">{p.description}</div>}
                <div className="mt-1 flex flex-wrap gap-3 text-xs hc-muted">
                  {isSafeUrl(p.repo_url) && (
                    <TextLink href={p.repo_url} external>
                      Repo
                    </TextLink>
                  )}
                  {isSafeUrl(p.demo_url) && (
                    <TextLink href={p.demo_url} external>
                      Demo
                    </TextLink>
                  )}
                  {p.hackatime_projects.length > 0 && <span>Hackatime: {p.hackatime_projects.join(", ")}</span>}
                  <span>Created {formatDate(p.created_at)}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <OrdersCard orders={orders} funding={funding} fulfillmentHref={fulfillmentHref} />

      {owner && (
        <Card padding="flush">
          <CardHeader title="Reports" icon="flag-fill" count={reports.length} />
          {reports.length === 0 ? (
            <EmptyState title="No reports filed against this player" icon="checkmark-all" />
          ) : (
            <ul>
              {reports.map((r) => (
                <li key={r.id} className={ROW}>
                  <div className="flex flex-wrap items-baseline gap-3">
                    <Badge tone={r.status === "open" ? "warning" : "neutral"}>{r.status}</Badge>
                    <span className="min-w-0 flex-1 break-words text-sm">
                      {r.reason || <Muted>No reason given</Muted>}
                    </span>
                    <Muted className="shrink-0 text-xs">
                      by {r.reporter_name}, <Mono>{formatDateTime(r.created_at)}</Mono>
                    </Muted>
                  </div>
                  {r.context.length > 0 && (
                    <div className="mt-2">
                      <Details summary={`Chat context (${r.context.length})`}>
                        <div className="flex flex-col gap-1 text-sm">
                          {r.context.map((c, i) => (
                            <div key={i} className="break-words">
                              <span
                                className="font-bold"
                                style={{ color: c.name === r.target_name ? "var(--primary)" : undefined }}
                              >
                                {c.name}
                              </span>
                              <Muted>: </Muted>
                              {c.text}
                            </div>
                          ))}
                        </div>
                      </Details>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card padding="flush">
          <CardHeader title="Violations" icon="important" count={violations.length} />
          {violations.length === 0 ? (
            <EmptyState title="Clean record" icon="checkmark-all" />
          ) : (
            <ul>
              {violations.map((v) => (
                <li key={v.id} className={`${ROW} flex items-baseline gap-3`}>
                  <Badge tone="warning">{v.kind}</Badge>
                  <span className="flex-1 break-words text-sm">{v.content}</span>
                  <Muted className="shrink-0 text-xs">
                    <Mono>{formatDateTime(v.created_at)}</Mono>
                  </Muted>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card padding="flush">
          <CardHeader title="Bans" icon="private" count={bans.length} />
          {bans.length === 0 ? (
            <EmptyState title="Never banned" icon="checkmark-all" />
          ) : (
            <ul>
              {bans.map((b) => (
                <li key={b.id} className={`${ROW} flex flex-wrap items-baseline gap-3 text-sm`}>
                  {banIsActive(b) ? (
                    <Badge tone="danger">Active</Badge>
                  ) : (
                    <Badge>{b.lifted_at ? "Lifted" : "Expired"}</Badge>
                  )}
                  <span className="flex-1">
                    {b.reason || "(no reason)"}, by {b.banned_by || "?"}
                  </span>
                  <Muted className="text-xs">
                    <Mono>
                      {formatDateTime(b.created_at)} to {b.expires_at ? formatDateTime(b.expires_at) : "forever"}
                    </Mono>
                  </Muted>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card padding="flush">
        <CardHeader title="Last known positions" icon="map-pin" />
        <Table headers={["Scene", "X", "Y", "Facing", "Updated"]}>
          {states.map((s) => (
            <tr key={s.scene}>
              <td>
                <Mono>{s.scene}</Mono>
              </td>
              <td className="tabular-nums">{Math.round(s.pos_x)}</td>
              <td className="tabular-nums">{Math.round(s.pos_y)}</td>
              <td>{s.direction}</td>
              <td>
                <Muted>
                  <Mono>{formatDateTime(s.updated_at)}</Mono>
                </Muted>
              </td>
            </tr>
          ))}
          {states.length === 0 && <EmptyRow colSpan={5} title="Never entered the world" icon="map-pin" />}
        </Table>
      </Card>

      <Card padding="flush">
        <CardHeader title="Activity log" icon="history" count={filteredLog.length} />
        <LinkTabs active={logFilter} tabs={logTabs} />
        {filteredLog.length === 0 ? (
          <EmptyState
            title={logFilter === "all" ? "No activity yet" : `No ${ACTIVITY_FILTER_LABEL[logFilter].toLowerCase()} activity`}
            icon="history"
          />
        ) : (
          <ul>
            {filteredLog.map(({ action: a, display }) => (
              <li key={a.id} className={`${ROW} flex flex-wrap items-baseline gap-3 text-sm`}>
                <span title={a.action}>
                  <Badge tone={display.tone}>{display.label}</Badge>
                </span>
                <span className="flex-1 break-words">{a.detail}</span>
                <Muted className="text-xs">
                  {display.system ? (
                    <Badge tone="info" outline>
                      Automated
                    </Badge>
                  ) : (
                    a.actor || "-"
                  )}
                  , <Mono>{formatDateTime(a.created_at)}</Mono>
                </Muted>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

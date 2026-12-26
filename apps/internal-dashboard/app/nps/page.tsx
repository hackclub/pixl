import { requirePage } from "@/lib/guard";
import { listNpsRows } from "@/lib/nps";
import {
  BAND_GROUPS,
  averageRatings,
  bucketProfiles,
  bucketShares,
  commentRate,
  median,
  npsByBand,
  weakestSegment,
  isWave,
  npsBucket,
  npsBySegment,
  npsScore,
  scoreDistribution,
  waveTrend,
} from "@/lib/npsMath";
import { rafflePool } from "@/lib/npsRaffle";
import { ActionButton, Badge, Card, CardHeader, EmptyState, LinkTabs, Muted, PageHeader, Stat, StatGrid, Table, formatDate } from "@/app/_ui/ui";
import { BandBars, RatingBars, ScoreColumns, ShareBar, TrendBars } from "./NpsCharts";
import { ExportPanel } from "./ExportPanel";
import { RafflePicker } from "./RafflePicker";
import { toggleNpsDismissed } from "./actions";
import "./nps.css";

export const dynamic = "force-dynamic";

export const metadata = { title: "NPS" };

const ANSWERS_SHOWN = 500;

const signed = (n: number | null) => (n === null ? "-" : n > 0 ? `+${n}` : String(n));

const withUnit = (v: number | null, unit: string) => (v === null ? "-" : `${v}${unit}`);

function medianOf(values: (number | null)[]): number | null {
  const m = median(values.filter((v): v is number => v !== null));
  return m === null ? null : Math.round(m * 10) / 10;
}

export default async function NpsPage({ searchParams }: { searchParams: Promise<{ wave?: string }> }) {
  await requirePage("owner");
  const { wave } = await searchParams;
  const all = await listNpsRows();

  const waves = [...new Set(all.map((r) => r.wave))].sort().reverse();
  const active = isWave(wave) && waves.includes(wave) ? wave : "all";
  const inWave = active === "all" ? all : all.filter((r) => r.wave === active);
  // Dismissed answers stay listed at the bottom but count towards nothing.
  const counted = all.filter((r) => !r.dismissed);
  const rows = inWave.filter((r) => !r.dismissed);
  const dismissed = inWave.length - rows.length;

  const tabs = [
    { key: "all", href: "/nps", label: "All time", count: counted.length },
    ...waves.map((w) => ({ key: w, href: `/nps?wave=${w}`, label: w, count: counted.filter((r) => r.wave === w).length })),
  ];

  const header = (
    <PageHeader
      title="NPS"
      description="What players said in the survey, and who said it."
    />
  );

  if (all.length === 0) {
    return (
      <>
        {header}
        <Card>
          <EmptyState title="No answers yet" icon="message">
            The survey is in preview, so only a small group of players can answer it right now. Answers show up here as they come in.
          </EmptyState>
        </Card>
      </>
    );
  }

  const score = npsScore(rows);
  const shares = bucketShares(rows);
  const trend = waveTrend(counted);
  const segments = npsBySegment(rows);
  const ratings = averageRatings(rows);
  const answers = inWave.slice(0, ANSWERS_SHOWN);
  const mean = rows.length ? (rows.reduce((s, r) => s + r.score, 0) / rows.length).toFixed(1) : "-";
  const profiles = bucketProfiles(rows);
  const bands = BAND_GROUPS.map((g) => ({ ...g, results: npsByBand(rows, g) }));
  const weakest = weakestSegment(rows);
  const lowestArea = ratings.filter((a) => a.avg !== null).sort((a, b) => a.avg! - b.avg!)[0];
  const medHours = medianOf(rows.map((r) => r.hackatimeHours));
  const medWait = medianOf(rows.map((r) => r.avgReviewWaitHours));
  const medFulfil = medianOf(rows.map((r) => r.avgFulfilDays));
  const withTicket = rows.length ? Math.round((rows.filter((r) => r.tickets > 0).length / rows.length) * 100) : 0;
  const written = commentRate(rows);
  const waveParam = active === "all" ? null : active;
  const poolCount = (eligibleOnly: boolean, skipStaff: boolean) => rafflePool(rows, { eligibleOnly, skipStaff }).length;
  const poolCounts = {
    everyone: poolCount(false, false),
    everyoneNoStaff: poolCount(false, true),
    eligible: poolCount(true, false),
    eligibleNoStaff: poolCount(true, true),
  };
  const tone = score === null ? undefined : score >= 30 ? "success" : score >= 0 ? "warning" : "danger";

  return (
    <div className="flex flex-col gap-6">
      {header}
      <LinkTabs tabs={tabs} active={active} />

      <StatGrid>
        <Stat label="NPS" value={signed(score)} icon="rep" tone={tone} hint="Happy players minus unhappy ones. Goes from -100 to +100." />
        <Stat label="Answers" value={rows.length} icon="message" hint={dismissed ? `${dismissed} dismissed, not counted` : undefined} />
        <Stat label="Average score" value={mean} icon="pie-chart" hint="Out of 10" />
        <Stat label="Happy players" value={`${shares.pct.promoters}%`} tone="success" hint={`${shares.promoters} answer${shares.promoters === 1 ? "" : "s"}`} />
        <Stat label="Unhappy players" value={`${shares.pct.detractors}%`} tone="danger" hint={`${shares.detractors} answer${shares.detractors === 1 ? "" : "s"}`} />
      </StatGrid>

      <StatGrid>
        <Stat label="Hours shipped" value={withUnit(medHours, "h")} icon="clock" hint="Typical hours logged on Hackatime before answering" />
        <Stat label="Review wait" value={withUnit(medWait, "h")} icon="view" hint="Typical wait from shipping to the first review" />
        <Stat label="Delivery time" value={withUnit(medFulfil, "d")} icon="package" hint="Typical days from order to delivery" />
        <Stat label="Opened a ticket" value={`${withTicket}%`} icon="support" hint="Players who opened a help ticket before answering" />
        <Stat label="Wrote something" value={written === null ? "-" : `${written}%`} icon="message" hint="Players who wrote a reason or an idea" />
      </StatGrid>

      <div className="grid items-start gap-6 xl:grid-cols-2">
        <Card>
          <CardHeader title="Pick someone at random" icon="party" />
          {/* Keyed by month so a winner never carries over to another tab. */}
          <RafflePicker key={active} wave={waveParam} counts={poolCounts} />
        </Card>
        <Card>
          <CardHeader title="Export" icon="download" />
          <p className="hc-caption mb-3 text-xs">
            Covers {waveParam ?? "all months"}. Dismissed answers are left out.
          </p>
          <ExportPanel wave={waveParam} />
        </Card>
      </div>

      {(weakest || lowestArea) && (
        <Card>
          <CardHeader title="What stands out" />
          <ul className="m-0 flex flex-col gap-2 pl-5">
            {weakest && (
              <li>
                <span className="font-bold">{weakest.label}</span> has NPS {signed(weakest.nps)}. That is {Math.abs(weakest.gap)} points below everyone ({weakest.n} answers).
              </li>
            )}
            {lowestArea && (
              <li>
                Lowest-rated area: <span className="font-bold">{lowestArea.label}</span>, {lowestArea.avg} out of 5 ({lowestArea.n} ratings).
              </li>
            )}
            {(() => {
              const review = profiles.find((p) => p.key === "review");
              if (!review || review.promoter === null || review.detractor === null) return null;
              return (
                <li>
                  Unhappy players waited {review.detractor}h for a review. Happy players waited {review.promoter}h.
                </li>
              );
            })()}
          </ul>
        </Card>
      )}

      <Card>
        <CardHeader title="Happy, neutral and unhappy" />
        <ShareBar shares={shares} />
      </Card>

      <Card>
        <CardHeader title="How people scored" />
        <ScoreColumns counts={scoreDistribution(rows)} />
      </Card>

      <Card>
        <CardHeader title="Rating by area" />
        <RatingBars items={ratings} />
        <p className="hc-caption mt-3 text-xs">Rating an area is optional. The number in brackets is how many players rated it.</p>
      </Card>

      <Card>
        <CardHeader title="NPS by group" />
        <Table headers={["Group", "Answers", "NPS"]}>
          {segments.map((s) => (
            <tr key={s.key}>
              <td>{s.label}</td>
              <td className="hc-mono">{s.n}</td>
              <td className="hc-mono">
                {s.n === 0 ? <Muted>-</Muted> : s.low ? <Muted>{signed(s.nps)}</Muted> : <span className="font-bold">{signed(s.nps)}</span>}{" "}
                {s.n > 0 && s.low && <Badge outline>few answers</Badge>}
              </td>
            </tr>
          ))}
        </Table>
        <p className="hc-caption mt-3 text-xs">A player can be in more than one group. With under 5 answers the number jumps around, so take it as a rough guess.</p>
      </Card>

      <Card>
        <CardHeader title="Happy vs unhappy players" />
        <Table headers={["Typical", "Happy (9-10)", "Neutral (7-8)", "Unhappy (0-6)"]}>
          {profiles.map((p) => (
            <tr key={p.key}>
              <td>{p.label}</td>
              {(["promoter", "passive", "detractor"] as const).map((b) => (
                <td key={b} className="hc-mono">
                  {p[b] === null ? <Muted>-</Muted> : withUnit(p[b], p.unit)} <Muted className="text-xs">({p.n[b]})</Muted>
                </td>
              ))}
            </tr>
          ))}
        </Table>
        <p className="hc-caption mt-3 text-xs">
          What a typical player in each group had been through. Review wait and delivery time only count players who got a review or a delivered order. The number in brackets is how many players that is.
        </p>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        {bands.map((g) => (
          <Card key={g.key}>
            <CardHeader title={`NPS by ${g.title.toLowerCase()}`} />
            <BandBars bands={g.results} />
          </Card>
        ))}
      </div>
      <p className="hc-caption -mt-3 text-xs">Faded bars have fewer than 5 answers. Players with no reviewed project or no delivered order are not in those two charts.</p>

      {trend.length > 1 && (
        <Card>
          <CardHeader title="NPS by month" />
          <TrendBars points={trend} />
        </Card>
      )}

      <Card>
        <CardHeader title="Every answer" />
        <p className="hc-caption mb-4 text-xs">Dismiss a junk answer to take it out of every number on this page. You can restore it any time.</p>
        {answers.length === 0 ? (
          <EmptyState title="No answers yet" icon="message" />
        ) : (
          <ul className="m-0 flex list-none flex-col gap-4 p-0">
            {answers.map((r) => {
              const b = npsBucket(r.score);
              return (
                <li key={r.id} className="flex flex-col gap-1 border-b border-[var(--border-strong)] pb-4 last:border-b-0 last:pb-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={b === "promoter" ? "success" : b === "passive" ? "yellow" : "danger"}>{r.score} / 10</Badge>
                    <span className="font-bold">{r.name ?? "Unknown player"}</span>
                    {r.slackId && <Muted className="hc-mono text-xs">{r.slackId}</Muted>}
                    <Muted className="text-xs">{formatDate(r.createdAt)}</Muted>
                    {r.dismissed && <Badge outline>dismissed</Badge>}
                    {r.canDismiss && (
                      <form action={toggleNpsDismissed} className="ml-auto">
                        <input type="hidden" name="id" value={r.id} />
                        <input type="hidden" name="dismiss" value={r.dismissed ? "0" : "1"} />
                        <ActionButton variant="outline" size="sm">
                          {r.dismissed ? "Restore" : "Dismiss"}
                        </ActionButton>
                      </form>
                    )}
                  </div>
                  {r.reason && <p className="m-0 break-words whitespace-pre-wrap">{r.reason}</p>}
                  {r.fixText && (
                    <p className="m-0 break-words whitespace-pre-wrap">
                      <Muted>Idea for next time: </Muted>
                      {r.fixText}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}

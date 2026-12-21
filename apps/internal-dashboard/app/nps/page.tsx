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
import { Badge, Card, CardHeader, EmptyState, LinkTabs, Muted, PageHeader, Stat, StatGrid, Table, formatDate } from "@/app/_ui/ui";
import { BandBars, RatingBars, ScoreColumns, ShareBar, TrendBars } from "./NpsCharts";

export const dynamic = "force-dynamic";

export const metadata = { title: "NPS" };

const COMMENTS_SHOWN = 100;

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
  const rows = active === "all" ? all : all.filter((r) => r.wave === active);

  const tabs = [
    { key: "all", href: "/nps", label: "All time", count: all.length },
    ...waves.map((w) => ({ key: w, href: `/nps?wave=${w}`, label: w, count: all.filter((r) => r.wave === w).length })),
  ];

  const header = (
    <PageHeader
      title="NPS"
      description="Answers to the player survey, with who gave each written answer."
    />
  );

  if (all.length === 0) {
    return (
      <>
        {header}
        <Card>
          <EmptyState title="No answers yet" icon="message">
            The survey is only open to the people listed in NPS_PREVIEW_SLACK_IDS while NPS_MODE is preview. Answers show up here as soon as one comes in.
          </EmptyState>
        </Card>
      </>
    );
  }

  const score = npsScore(rows);
  const shares = bucketShares(rows);
  const trend = waveTrend(all);
  const segments = npsBySegment(rows);
  const ratings = averageRatings(rows);
  const comments = rows.filter((r) => r.reason || r.fixText).slice(0, COMMENTS_SHOWN);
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
  const tone = score === null ? undefined : score >= 30 ? "success" : score >= 0 ? "warning" : "danger";

  return (
    <div className="flex flex-col gap-6">
      {header}
      <LinkTabs tabs={tabs} active={active} />

      <StatGrid>
        <Stat label="NPS" value={signed(score)} icon="rep" tone={tone} hint="Promoters minus detractors, from -100 to 100" />
        <Stat label="Answers" value={rows.length} icon="message" />
        <Stat label="Average score" value={mean} icon="pie-chart" hint="Out of 10" />
        <Stat label="Promoters" value={`${shares.pct.promoters}%`} tone="success" hint={`${shares.promoters} answer${shares.promoters === 1 ? "" : "s"}`} />
        <Stat label="Detractors" value={`${shares.pct.detractors}%`} tone="danger" hint={`${shares.detractors} answer${shares.detractors === 1 ? "" : "s"}`} />
      </StatGrid>

      <StatGrid>
        <Stat label="Hours shipped" value={withUnit(medHours, "h")} icon="clock" hint="Median Hackatime hours on projects shipped before answering" />
        <Stat label="Review wait" value={withUnit(medWait, "h")} icon="view" hint="Median of each player's average wait from ship to first verdict" />
        <Stat label="Fulfillment time" value={withUnit(medFulfil, "d")} icon="package" hint="Median of each player's average days from order to fulfilled" />
        <Stat label="Opened a ticket" value={`${withTicket}%`} icon="support" hint="Answers from players who opened a help ticket before answering" />
        <Stat label="Wrote something" value={written === null ? "-" : `${written}%`} icon="message" hint="Answers with a written reason or suggestion" />
      </StatGrid>

      {(weakest || lowestArea) && (
        <Card>
          <CardHeader title="What stands out" />
          <ul className="m-0 flex flex-col gap-2 pl-5">
            {weakest && (
              <li>
                <span className="font-bold">{weakest.label}</span> sits at NPS {signed(weakest.nps)}, {Math.abs(weakest.gap)} points under everyone ({weakest.n} answers).
              </li>
            )}
            {lowestArea && (
              <li>
                Lowest rated area: <span className="font-bold">{lowestArea.label}</span> at {lowestArea.avg} / 5 ({lowestArea.n} ratings).
              </li>
            )}
            {(() => {
              const review = profiles.find((p) => p.key === "review");
              if (!review || review.promoter === null || review.detractor === null) return null;
              return (
                <li>
                  Detractors waited a median {review.detractor}h for a verdict, promoters {review.promoter}h.
                </li>
              );
            })()}
          </ul>
        </Card>
      )}

      <Card>
        <CardHeader title="Who is happy" />
        <ShareBar shares={shares} />
      </Card>

      <Card>
        <CardHeader title="How people scored" />
        <ScoreColumns counts={scoreDistribution(rows)} />
      </Card>

      <Card>
        <CardHeader title="Rating by area" />
        <RatingBars items={ratings} />
        <p className="hc-caption mt-3 text-xs">Rating each area is optional, so the number of answers behind each bar is in brackets.</p>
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
        <p className="hc-caption mt-3 text-xs">Groups overlap, one player can be in several. Under 5 answers the number moves a lot, so treat it as a hint.</p>
      </Card>

      <Card>
        <CardHeader title="Promoters vs detractors" />
        <Table headers={["Median", "Promoters", "Passives", "Detractors"]}>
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
          What a typical player in each group had been through when they answered. Review wait and fulfillment time only count players who had a verdict or a fulfilled order, so the number of players behind each cell is in brackets.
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
      <p className="hc-caption -mt-3 text-xs">Faded bars have under 5 answers. Players with no reviewed project or no fulfilled order are left out of those two charts.</p>

      {trend.length > 1 && (
        <Card>
          <CardHeader title="NPS by month" />
          <TrendBars points={trend} />
        </Card>
      )}

      <Card>
        <CardHeader title="What people said" />
        {comments.length === 0 ? (
          <EmptyState title="No written answers yet" icon="message" />
        ) : (
          <ul className="m-0 flex list-none flex-col gap-4 p-0">
            {comments.map((r, i) => {
              const b = npsBucket(r.score);
              return (
                <li key={`${r.createdAt}-${i}`} className="flex flex-col gap-1 border-b border-[var(--border-strong)] pb-4 last:border-b-0 last:pb-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={b === "promoter" ? "success" : b === "passive" ? "yellow" : "danger"}>{r.score} / 10</Badge>
                    <span className="font-bold">{r.name ?? "Unknown player"}</span>
                    {r.slackId && <Muted className="hc-mono text-xs">{r.slackId}</Muted>}
                    <Muted className="text-xs">{formatDate(r.createdAt)}</Muted>
                  </div>
                  {r.reason && <p className="m-0 break-words whitespace-pre-wrap">{r.reason}</p>}
                  {r.fixText && (
                    <p className="m-0 break-words whitespace-pre-wrap">
                      <Muted>For the next program: </Muted>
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

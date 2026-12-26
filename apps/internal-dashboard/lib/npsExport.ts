// Files made from NPS answers. Pure: callers pass rows already narrowed to the
// month they want, with dismissed answers removed.
import { csvCell } from "./csv";
import { answersHtml, commentsHtml, reportHtml, scoresHtml, statsHtml, summaryHtml } from "./npsReport";
import {
  BAND_GROUPS,
  NPS_AREAS,
  averageRatings,
  bucketShares,
  commentRate,
  npsBucket,
  npsByBand,
  npsBySegment,
  npsScore,
  scoreDistribution,
  waveTrend,
  type NpsRow,
} from "./npsMath";

const GROUP = { promoter: "happy", passive: "neutral", detractor: "unhappy" } as const;

// Numbers stay numbers (a negative NPS must not be quoted as text); everything
// else goes through csvCell, which defuses spreadsheet formulas.
const cell = (v: unknown) => (typeof v === "number" ? String(v) : csvCell(v));

// The byte order mark makes Excel read the file as UTF-8 (players type emoji).
function csv(header: string[], rows: unknown[][]): string {
  return "\uFEFF" + [header, ...rows].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}

const mean = (rows: NpsRow[]) =>
  rows.length ? Math.round((rows.reduce((s, r) => s + r.score, 0) / rows.length) * 10) / 10 : "";

const signed = (n: number | null) => (n === null ? "-" : n > 0 ? `+${n}` : String(n));

// Only used to name the columns when there are no answers.
const BLANK: NpsRow = {
  id: 0, dismissed: false, wave: "", score: 0, reason: "", fixText: "", ratings: {}, createdAt: "",
  hasApproved: false, hasOrder: false, isStaff: false, tenureDays: null, shipped: 0, approvedHours: 0,
  hackatimeHours: 0, avgReviewWaitHours: null, waitingOnReview: false, changesRequested: false,
  orders: 0, avgFulfilDays: null, openOrders: 0, tickets: 0,
};

function answerRecords(rows: NpsRow[]) {
  return rows.map((r) => ({
    answered_at: r.createdAt,
    month: r.wave,
    name: r.name ?? "",
    slack_id: r.slackId ?? "",
    score: r.score,
    group: GROUP[npsBucket(r.score)],
    reason: r.reason,
    idea: r.fixText,
    ...Object.fromEntries(NPS_AREAS.map((a) => [`rating_${a.key}`, r.ratings[a.key] ?? ""])),
    projects_shipped: r.shipped,
    hackatime_hours: Math.round(r.hackatimeHours * 10) / 10,
    approved_hours: r.approvedHours,
    shop_orders: r.orders,
    help_tickets: r.tickets,
    staff: r.isStaff ? "yes" : "no",
  }));
}

export function answersCsv(rows: NpsRow[]): string {
  const records = answerRecords(rows);
  const header = Object.keys(answerRecords([BLANK])[0]!);
  return csv(header, records.map((r) => Object.values(r)));
}

export function answersJson(rows: NpsRow[]): string {
  return JSON.stringify(answerRecords(rows), null, 2) + "\n";
}

// Numbers only: no names, no Slack IDs, no written text.
export function scoresCsv(rows: NpsRow[]): string {
  return csv(
    ["date", "month", "score", "group", ...NPS_AREAS.map((a) => `rating_${a.key}`)],
    rows.map((r) => [r.createdAt.slice(0, 10), r.wave, r.score, GROUP[npsBucket(r.score)], ...NPS_AREAS.map((a) => r.ratings[a.key] ?? "")]),
  );
}

export function statsCsv(rows: NpsRow[]): string {
  const shares = bucketShares(rows);
  const out: unknown[][] = [
    ["overall", "NPS", npsScore(rows) ?? "", rows.length],
    ["overall", "Average score (out of 10)", mean(rows), rows.length],
    ["overall", "Happy (9-10) %", shares.pct.promoters, shares.promoters],
    ["overall", "Neutral (7-8) %", shares.pct.passives, shares.passives],
    ["overall", "Unhappy (0-6) %", shares.pct.detractors, shares.detractors],
    ["overall", "Wrote something %", commentRate(rows) ?? "", rows.length],
    ...scoreDistribution(rows).map((n, score) => ["score", String(score), n, n]),
    ...averageRatings(rows).map((a) => ["rating (out of 5)", a.label, a.avg ?? "", a.n]),
    ...npsBySegment(rows).map((s) => ["NPS by group", s.label, s.nps ?? "", s.n]),
    ...BAND_GROUPS.flatMap((g) => npsByBand(rows, g).map((b) => [`NPS by ${g.title.toLowerCase()}`, b.label, b.nps ?? "", b.n])),
    ...waveTrend(rows).map((w) => ["NPS by month", w.wave, w.nps ?? "", w.n]),
  ];
  return csv(["section", "label", "value", "answers"], out);
}

// Short enough to paste into Slack. No names.
export function summaryMarkdown(rows: NpsRow[], scope: string): string {
  const title = `*Pixl NPS (${scope})*`;
  if (rows.length === 0) return `${title}\nNo answers yet.\n`;
  const shares = bucketShares(rows);
  const ratings = averageRatings(rows).filter((a) => a.avg !== null);
  return [
    title,
    `NPS *${signed(npsScore(rows))}* from ${rows.length} answer${rows.length === 1 ? "" : "s"}, average ${mean(rows)}/10`,
    `• Happy ${shares.pct.promoters}% · Neutral ${shares.pct.passives}% · Unhappy ${shares.pct.detractors}%`,
    ...(ratings.length ? ["", "*Ratings by area*", ...ratings.map((a) => `• ${a.label}: ${a.avg}/5 (${a.n})`)] : []),
    "",
  ].join("\n");
}

// Everything players wrote, lowest scores first. No names.
export function commentsMarkdown(rows: NpsRow[], scope: string): string {
  const written = rows.filter((r) => r.reason.trim() || r.fixText.trim()).sort((a, b) => a.score - b.score);
  const lines = [`# Pixl NPS written feedback (${scope})`, ""];
  if (written.length === 0) lines.push("Nothing written yet.");
  for (const r of written) {
    lines.push(`## ${r.score}/10, ${r.createdAt.slice(0, 10)}`);
    if (r.reason.trim()) lines.push("", r.reason.trim());
    if (r.fixText.trim()) lines.push("", `Idea: ${r.fixText.trim()}`);
    lines.push("");
  }
  return lines.join("\n") + "\n";
}

export const EXPORT_KINDS = {
  "answers-csv": { file: "answers", ext: "csv", type: "text/csv", build: answersCsv },
  "answers-json": { file: "answers", ext: "json", type: "application/json", build: answersJson },
  "scores-csv": { file: "scores", ext: "csv", type: "text/csv", build: scoresCsv },
  "stats-csv": { file: "stats", ext: "csv", type: "text/csv", build: statsCsv },
  summary: { file: "summary", ext: "md", type: "text/markdown", build: summaryMarkdown },
  comments: { file: "feedback", ext: "md", type: "text/markdown", build: commentsMarkdown },
  // The HTML versions share the "page-" prefix: next.config.ts gives that path
  // its own strict CSP.
  "page-report": { file: "report", ext: "html", type: "text/html", build: reportHtml },
  "page-answers": { file: "answers", ext: "html", type: "text/html", build: answersHtml },
  "page-stats": { file: "stats", ext: "html", type: "text/html", build: statsHtml },
  "page-scores": { file: "scores", ext: "html", type: "text/html", build: scoresHtml },
  "page-comments": { file: "feedback", ext: "html", type: "text/html", build: commentsHtml },
  "page-summary": { file: "summary", ext: "html", type: "text/html", build: summaryHtml },
} satisfies Record<string, { file: string; ext: string; type: string; build: (rows: NpsRow[], scope: string) => string }>;

export type ExportKind = keyof typeof EXPORT_KINDS;

export function isExportKind(v: unknown): v is ExportKind {
  return typeof v === "string" && Object.hasOwn(EXPORT_KINDS, v);
}

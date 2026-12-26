// Pure maths for the NPS results page. No DB and no Next, so it is unit-testable.
// The standard NPS buckets: 9-10 promoters, 7-8 passives, 0-6 detractors.

export const NPS_AREAS = [
  { key: "onboarding", label: "Getting started and the rules" },
  { key: "reviews", label: "Review speed and fairness" },
  { key: "shop", label: "The shop and the prizes" },
  { key: "communication", label: "Communication (Slack, DMs, support)" },
] as const;

export interface NpsRow {
  id: number;
  /** An owner threw this answer out: it counts towards no number. */
  dismissed: boolean;
  /** False until the dismissal columns exist in the database. */
  canDismiss?: boolean;
  wave: string;
  score: number;
  reason: string;
  fixText: string;
  ratings: Record<string, number>;
  createdAt: string;
  hasApproved: boolean;
  hasOrder: boolean;
  isStaff: boolean;
  /** Who answered. Only the owner-only NPS page shows these. */
  name?: string;
  slackId?: string;
  playerId?: string;
  /** Raffle facts, judged today rather than at answer time. */
  shippedNow?: boolean;
  bannedNow?: boolean;
  /** Days between signing up and answering. */
  tenureDays: number | null;
  /** Projects sent in for review before answering. */
  shipped: number;
  /** Approved hours across approved projects (as of now, see lib/nps.ts). */
  approvedHours: number;
  /** Hackatime hours on projects shipped before answering. */
  hackatimeHours: number;
  /** Mean hours from first ship to first verdict, null when nothing was reviewed yet. */
  avgReviewWaitHours: number | null;
  /** A shipped project had no verdict yet when they answered. */
  waitingOnReview: boolean;
  /** A reviewer asked for changes or rejected a project before they answered. */
  changesRequested: boolean;
  /** Non-cancelled shop orders placed before answering. */
  orders: number;
  /** Mean days from order to fulfilled, over orders done before answering. */
  avgFulfilDays: number | null;
  /** Orders still not fulfilled when they answered. */
  openOrders: number;
  /** Help tickets opened before answering. */
  tickets: number;
}

export type NpsBucket = "promoter" | "passive" | "detractor";

export function npsBucket(score: number): NpsBucket {
  if (score >= 9) return "promoter";
  if (score >= 7) return "passive";
  return "detractor";
}

// % promoters minus % detractors, rounded, -100..100. Null with no answers.
export function npsScore(rows: Pick<NpsRow, "score">[]): number | null {
  if (rows.length === 0) return null;
  const p = rows.filter((r) => npsBucket(r.score) === "promoter").length;
  const d = rows.filter((r) => npsBucket(r.score) === "detractor").length;
  return Math.round(((p - d) / rows.length) * 100);
}

export interface BucketShares {
  total: number;
  promoters: number;
  passives: number;
  detractors: number;
  /** Whole percentages that always add up to 100 (largest remainder), 0s when empty. */
  pct: { promoters: number; passives: number; detractors: number };
}

export function bucketShares(rows: Pick<NpsRow, "score">[]): BucketShares {
  const total = rows.length;
  const promoters = rows.filter((r) => npsBucket(r.score) === "promoter").length;
  const passives = rows.filter((r) => npsBucket(r.score) === "passive").length;
  const detractors = total - promoters - passives;
  if (total === 0) return { total, promoters, passives, detractors, pct: { promoters: 0, passives: 0, detractors: 0 } };
  const raw = [promoters, passives, detractors].map((n) => (n / total) * 100);
  const floors = raw.map(Math.floor);
  let left = 100 - floors.reduce((a, b) => a + b, 0);
  const order = raw.map((v, i) => ({ i, frac: v - Math.floor(v) })).sort((a, b) => b.frac - a.frac);
  for (const { i } of order) {
    if (left <= 0) break;
    floors[i]! += 1;
    left -= 1;
  }
  return { total, promoters, passives, detractors, pct: { promoters: floors[0]!, passives: floors[1]!, detractors: floors[2]! } };
}

// How many answers gave each score 0..10.
export function scoreDistribution(rows: Pick<NpsRow, "score">[]): number[] {
  const out = Array.from({ length: 11 }, () => 0);
  for (const r of rows) if (Number.isInteger(r.score) && r.score >= 0 && r.score <= 10) out[r.score]! += 1;
  return out;
}

// Mean 1..5 rating per area, ignoring answers that skipped it.
export function averageRatings(rows: Pick<NpsRow, "ratings">[]): { key: string; label: string; avg: number | null; n: number }[] {
  return NPS_AREAS.map(({ key, label }) => {
    const values = rows.map((r) => r.ratings[key]).filter((v): v is number => typeof v === "number" && v >= 1 && v <= 5);
    const n = values.length;
    return { key, label, n, avg: n ? Math.round((values.reduce((a, b) => a + b, 0) / n) * 10) / 10 : null };
  });
}

export const SEGMENTS: { key: string; label: string; test: (r: NpsRow) => boolean }[] = [
  { key: "approved", label: "Has an approved project", test: (r) => r.hasApproved },
  { key: "no-approved", label: "No approved project yet", test: (r) => !r.hasApproved },
  { key: "ordered", label: "Placed a shop order", test: (r) => r.hasOrder },
  { key: "no-order", label: "Never ordered", test: (r) => !r.hasOrder },
  { key: "waiting", label: "Had a project waiting on review", test: (r) => r.waitingOnReview },
  { key: "changes", label: "Got changes requested or a rejection", test: (r) => r.changesRequested },
  { key: "open-order", label: "Had an order not fulfilled yet", test: (r) => r.openOrders > 0 },
  { key: "ticket", label: "Opened a help ticket", test: (r) => r.tickets > 0 },
  { key: "no-ticket", label: "Never opened a help ticket", test: (r) => r.tickets === 0 },
  { key: "staff", label: "Staff (reviewer, fulfiller, helper)", test: (r) => r.isStaff },
];

// Below this many answers a segment's NPS swings too much to trust.
export const LOW_SAMPLE = 5;

export function npsBySegment(rows: NpsRow[]): { key: string; label: string; n: number; nps: number | null; low: boolean }[] {
  return SEGMENTS.map((s) => {
    const subset = rows.filter(s.test);
    return { key: s.key, label: s.label, n: subset.length, nps: npsScore(subset), low: subset.length < LOW_SAMPLE };
  });
}

// One point per wave, oldest first.
export function waveTrend(rows: NpsRow[]): { wave: string; n: number; nps: number | null }[] {
  const byWave = new Map<string, NpsRow[]>();
  for (const r of rows) byWave.set(r.wave, [...(byWave.get(r.wave) ?? []), r]);
  return [...byWave.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([wave, list]) => ({ wave, n: list.length, nps: npsScore(list) }));
}

export function isWave(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

// --- Experience vs score --------------------------------------------------

/** Median of the values that exist, to one decimal. */
export function roundedMedian(values: (number | null)[]): number | null {
  const m = median(values.filter((v): v is number => v !== null));
  return m === null ? null : Math.round(m * 10) / 10;
}

export function median(values: number[]): number | null {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid]! : (v[mid - 1]! + v[mid]!) / 2;
}

export interface Metric {
  key: string;
  label: string;
  unit: string;
  /** null means "not applicable to this player" and is left out of medians and bands. */
  value: (r: NpsRow) => number | null;
}

export const METRICS: Metric[] = [
  { key: "shipped", label: "Projects shipped", unit: "", value: (r) => r.shipped },
  { key: "hackatime", label: "Hours shipped (Hackatime)", unit: "h", value: (r) => r.hackatimeHours },
  { key: "approved", label: "Approved hours", unit: "h", value: (r) => r.approvedHours },
  { key: "review", label: "Review wait", unit: "h", value: (r) => r.avgReviewWaitHours },
  { key: "orders", label: "Shop orders", unit: "", value: (r) => r.orders },
  { key: "fulfil", label: "Fulfillment time", unit: "d", value: (r) => r.avgFulfilDays },
  { key: "tickets", label: "Help tickets", unit: "", value: (r) => r.tickets },
  { key: "tenure", label: "Days in the program", unit: "d", value: (r) => r.tenureDays },
];

export interface ProfileRow {
  key: string;
  label: string;
  unit: string;
  promoter: number | null;
  passive: number | null;
  detractor: number | null;
  /** Players in each bucket the metric applied to. */
  n: { promoter: number; passive: number; detractor: number };
}

// Median of each metric per bucket: what a typical promoter, passive and
// detractor had been through when they answered.
export function bucketProfiles(rows: NpsRow[]): ProfileRow[] {
  return METRICS.map((m) => {
    const pick = (b: NpsBucket) => rows.filter((r) => npsBucket(r.score) === b).map(m.value).filter((v): v is number => v !== null);
    const p = pick("promoter");
    const pa = pick("passive");
    const d = pick("detractor");
    return {
      key: m.key,
      label: m.label,
      unit: m.unit,
      promoter: round1(median(p)),
      passive: round1(median(pa)),
      detractor: round1(median(d)),
      n: { promoter: p.length, passive: pa.length, detractor: d.length },
    };
  });
}

export interface Band {
  label: string;
  /** Inclusive lower bound, exclusive upper bound. */
  min: number;
  max: number;
}

export interface BandGroup {
  key: string;
  title: string;
  metric: string;
  bands: Band[];
}

const INF = Number.POSITIVE_INFINITY;

export const BAND_GROUPS: BandGroup[] = [
  {
    key: "hackatime",
    title: "Hours shipped",
    metric: "hackatime",
    bands: [
      { label: "None", min: 0, max: 0.01 },
      { label: "Under 10h", min: 0.01, max: 10 },
      { label: "10-50h", min: 10, max: 50 },
      { label: "50h+", min: 50, max: INF },
    ],
  },
  {
    key: "review",
    title: "Review wait",
    metric: "review",
    bands: [
      { label: "Under 1 day", min: 0, max: 24 },
      { label: "1-3 days", min: 24, max: 72 },
      { label: "3-7 days", min: 72, max: 168 },
      { label: "Over a week", min: 168, max: INF },
    ],
  },
  {
    key: "fulfil",
    title: "Fulfillment time",
    metric: "fulfil",
    bands: [
      { label: "Under 3 days", min: 0, max: 3 },
      { label: "3-7 days", min: 3, max: 7 },
      { label: "1-3 weeks", min: 7, max: 21 },
      { label: "Over 3 weeks", min: 21, max: INF },
    ],
  },
  {
    key: "tickets",
    title: "Help tickets",
    metric: "tickets",
    bands: [
      { label: "None", min: 0, max: 1 },
      { label: "1", min: 1, max: 2 },
      { label: "2-4", min: 2, max: 5 },
      { label: "5+", min: 5, max: INF },
    ],
  },
];

export interface BandResult {
  label: string;
  n: number;
  nps: number | null;
  low: boolean;
}

// NPS per band of one metric. Players the metric does not apply to (null) are left out.
export function npsByBand(rows: NpsRow[], group: BandGroup): BandResult[] {
  const metric = METRICS.find((m) => m.key === group.metric);
  if (!metric) return [];
  return group.bands.map((b) => {
    const subset = rows.filter((r) => {
      const v = metric.value(r);
      return v !== null && v >= b.min && v < b.max;
    });
    return { label: b.label, n: subset.length, nps: npsScore(subset), low: subset.length < LOW_SAMPLE };
  });
}

// Share of answers with any written text.
export function commentRate(rows: Pick<NpsRow, "reason" | "fixText">[]): number | null {
  if (rows.length === 0) return null;
  return Math.round((rows.filter((r) => r.reason.trim() || r.fixText.trim()).length / rows.length) * 100);
}

// The segment that pulls NPS down the most versus everyone, among segments
// with enough answers. Null when no segment is both trusted and below overall.
export function weakestSegment(rows: NpsRow[]): { label: string; nps: number; gap: number; n: number } | null {
  const overall = npsScore(rows);
  if (overall === null) return null;
  let worst: { label: string; nps: number; gap: number; n: number } | null = null;
  for (const s of npsBySegment(rows)) {
    if (s.low || s.nps === null || s.key === "staff") continue;
    const gap = s.nps - overall;
    if (gap < 0 && (!worst || gap < worst.gap)) worst = { label: s.label, nps: s.nps, gap, n: s.n };
  }
  return worst;
}

function round1(v: number | null): number | null {
  return v === null ? null : Math.round(v * 10) / 10;
}

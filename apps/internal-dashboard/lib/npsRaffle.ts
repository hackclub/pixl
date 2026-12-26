// Who can be drawn from the NPS answers. Pure, so it is unit-testable.
import type { NpsRow } from "./npsMath";

// "Real feedback" for the grant raffle: at least this many written words across
// the reason and the idea. The draw shows the text, so an owner can still redraw.
export const MIN_FEEDBACK_WORDS = 4;

export function hasRealFeedback(r: Pick<NpsRow, "reason" | "fixText">): boolean {
  const words = `${r.reason} ${r.fixText}`.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  return words.length >= MIN_FEEDBACK_WORDS;
}

export interface RaffleOptions {
  /** Only players who meet the grant rules: shipped project and real feedback. */
  eligibleOnly: boolean;
  skipStaff: boolean;
}

export interface Entrant {
  /** The answer shown when this player is drawn: their best written one. */
  answerId: number;
  playerId: string;
  name: string;
  slackId?: string;
  score: number;
  reason: string;
  fixText: string;
  shipped: boolean;
  realFeedback: boolean;
  isStaff: boolean;
}

// One entry per player however many months they answered, so everyone has the
// same odds. Dismissed answers and banned players are never in the pool.
export function rafflePool(rows: NpsRow[], options: RaffleOptions): Entrant[] {
  const byPlayer = new Map<string, Entrant>();
  for (const r of rows) {
    if (r.dismissed || r.bannedNow || !r.playerId) continue;
    if (options.skipStaff && r.isStaff) continue;
    const real = hasRealFeedback(r);
    const seen = byPlayer.get(r.playerId);
    // Rows come newest first; keep the newest unless a later one has the feedback.
    if (seen && (seen.realFeedback || !real)) continue;
    byPlayer.set(r.playerId, {
      answerId: r.id,
      playerId: r.playerId,
      name: r.name ?? "Unknown player",
      slackId: r.slackId,
      score: r.score,
      reason: r.reason,
      fixText: r.fixText,
      shipped: r.shippedNow === true,
      realFeedback: real,
      isStaff: r.isStaff,
    });
  }
  const pool = [...byPlayer.values()];
  return options.eligibleOnly ? pool.filter((e) => e.shipped && e.realFeedback) : pool;
}

import { describe, expect, test } from "bun:test";
import type { NpsRow } from "./npsMath";
import { hasRealFeedback, rafflePool } from "./npsRaffle";

function row(playerId: string, extra: Partial<NpsRow> = {}): NpsRow {
  return {
    id: 1, dismissed: false, wave: "2026-12", score: 8, reason: "", fixText: "", ratings: {},
    createdAt: "2026-12-15T10:00:00.000Z", hasApproved: false, hasOrder: false, isStaff: false,
    tenureDays: 10, shipped: 0, approvedHours: 0, hackatimeHours: 0, avgReviewWaitHours: null,
    waitingOnReview: false, changesRequested: false, orders: 0, avgFulfilDays: null, openOrders: 0,
    tickets: 0, playerId, shippedNow: true, bannedNow: false, ...extra,
  };
}

const feedback = "the review queue felt slow";
const everyone = { eligibleOnly: false, skipStaff: false };
const eligible = { eligibleOnly: true, skipStaff: false };
const ids = (rows: NpsRow[], options = everyone) => rafflePool(rows, options).map((e) => e.playerId);

describe("hasRealFeedback", () => {
  test("needs a few words, across the reason and the idea", () => {
    expect(hasRealFeedback({ reason: "", fixText: "" })).toBe(false);
    expect(hasRealFeedback({ reason: "good", fixText: "" })).toBe(false);
    expect(hasRealFeedback({ reason: ". . . . .", fixText: "" })).toBe(false);
    expect(hasRealFeedback({ reason: "reviews were", fixText: "too slow" })).toBe(true);
  });
});

describe("rafflePool", () => {
  test("gives each player one entry however many months they answered", () => {
    expect(ids([row("a", { wave: "2026-12" }), row("a", { wave: "2026-11" }), row("b")])).toEqual(["a", "b"]);
  });
  test("leaves out dismissed answers and banned players", () => {
    expect(ids([row("a", { dismissed: true }), row("b", { bannedNow: true }), row("c")])).toEqual(["c"]);
  });
  test("can leave out staff", () => {
    expect(ids([row("a", { isStaff: true }), row("b")], { eligibleOnly: false, skipStaff: true })).toEqual(["b"]);
  });
  test("eligible only: a shipped project and real feedback, both required", () => {
    const rows = [
      row("ok", { reason: feedback }),
      row("quiet"),
      row("unshipped", { reason: feedback, shippedNow: false }),
    ];
    expect(ids(rows, eligible)).toEqual(["ok"]);
    expect(ids(rows)).toEqual(["ok", "quiet", "unshipped"]);
  });
  test("an older written answer still counts when the newest one is empty", () => {
    const [entry] = rafflePool([row("a", { id: 2 }), row("a", { id: 1, reason: feedback })], eligible);
    expect(entry?.answerId).toBe(1);
  });
});

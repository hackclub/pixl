import type { EligibilityResult } from "@/lib/eligibility/engine";

// A short-lived, per-process memo of the fulfillment list's eligibility
// badges. Clicking an order re-renders the whole fulfillment page on the
// server, and re-evaluating funding for every listed order (up to 200 players'
// projects, ships and Airtable state) on each click is what made selecting an
// order take seconds. The list only needs a recent answer; the selected order
// is always evaluated fresh by the page, so actions never rely on this cache.
//
// Entries are keyed by order id plus a fingerprint of the order's own state
// (status and its latest stamp), so an order that moves stage misses the cache
// immediately. Changes to the player's other orders are picked up within TTL.

export const ELIGIBILITY_LIST_TTL_MS = 30_000;
const MAX_ENTRIES = 5_000;

interface Entry {
  at: number;
  fingerprint: string;
  result: EligibilityResult;
  // Set when the result came from a live evaluation the server itself just
  // ran for an action on this order (a claim). The next render may use it
  // once for the selected order instead of evaluating again.
  freshUntil?: number;
}

// How long a handed-off live result may stand in for the selected order's
// fresh evaluation. Covers the redirect right after the action, nothing more.
export const ELIGIBILITY_HANDOFF_MS = 20_000;

const entries = new Map<number, Entry>();

export function orderFingerprint(o: { status: string; flagged_at?: string | null }, updated: string): string {
  return `${o.status}|${updated}|${o.flagged_at ?? ""}`;
}

export function getCachedEligibility(id: number, fingerprint: string, now = Date.now()): EligibilityResult | undefined {
  const e = entries.get(id);
  if (!e) return undefined;
  if (e.fingerprint !== fingerprint || now - e.at >= ELIGIBILITY_LIST_TTL_MS) {
    entries.delete(id);
    return undefined;
  }
  return e.result;
}

export function setCachedEligibility(id: number, fingerprint: string, result: EligibilityResult, now = Date.now()): void {
  if (entries.size >= MAX_ENTRIES) {
    // Drop the oldest insertion; Map iterates in insertion order.
    const first = entries.keys().next();
    if (!first.done) entries.delete(first.value);
  }
  entries.delete(id);
  entries.set(id, { at: now, fingerprint, result });
}

// Store a result the server just evaluated live (e.g. inside claimOrder), so
// the post-action render neither re-evaluates it for the list nor for the
// selected pane. Single use for the pane: takeFreshEligibility consumes it.
export function handOffEligibility(id: number, fingerprint: string, result: EligibilityResult, now = Date.now()): void {
  setCachedEligibility(id, fingerprint, result, now);
  const e = entries.get(id);
  if (e) e.freshUntil = now + ELIGIBILITY_HANDOFF_MS;
}

export function takeFreshEligibility(id: number, fingerprint: string, now = Date.now()): EligibilityResult | undefined {
  const e = entries.get(id);
  if (!e || e.freshUntil === undefined || e.fingerprint !== fingerprint || now >= e.freshUntil) return undefined;
  e.freshUntil = undefined;
  return e.result;
}

export function clearEligibilityListCache(): void {
  entries.clear();
}

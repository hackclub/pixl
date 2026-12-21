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
}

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

export function clearEligibilityListCache(): void {
  entries.clear();
}

// The Hack Club events the signed-in dashboard banner points to now that
// Pixl has ended: Crossroads and Phantom, with Fellows to follow. The banner
// shows one at a time and moves on to the next every PROMO_ROTATE_MS, so with
// a single entry it simply stays put.
//
// Adding Fellows once it has assets:
//   1. add "fellows" to PromoId and an entry to PROMOS below (its url),
//   2. give it a view in PROMO_VIEWS in app/(shell)/promo-banner.tsx
//      (TypeScript fails the build until it has one),
//   3. drop its artwork in public/fellows/.
// The banner then cycles through all of them on its own.

import { PHANTOM_URL } from "./phantom";

export const PROMO_ROTATE_MS = 10_000;

export type PromoId = "crossroads" | "phantom";

export interface Promo {
  id: PromoId;
  /** Shown to screen readers and on the switcher dots. */
  name: string;
  /** The event's own site, without tracking parameters. */
  url: string;
}

export const PROMOS: readonly Promo[] = [
  { id: "crossroads", name: "Crossroads", url: "https://crossroads.hackclub.com/" },
  { id: "phantom", name: "Phantom", url: PHANTOM_URL },
];

/** Tags the link with where it came from, the same way the Phantom promos did. */
export function promoUrl(promo: Promo, medium: string): string {
  const url = new URL(promo.url);
  url.searchParams.set("utm_source", "pixl");
  url.searchParams.set("utm_medium", medium);
  url.searchParams.set("utm_campaign", promo.id);
  return url.toString();
}

/** The promo after `current`, wrapping around; always 0 for a list of one. */
export function nextPromoIndex(current: number, count: number): number {
  if (count <= 1) return 0;
  return (((current + 1) % count) + count) % count;
}

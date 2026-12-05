// Phantom is Hack Club's escape-room hackathon in Philadelphia. Every Pixl
// cross-promo points here, tagging the surface it came from so we can tell
// which placement actually sends people to the event.
export const PHANTOM_URL = "https://phantom.hackclub.com/";
export const PHANTOM_DATES = "Feb 12–14, 2027";

export function phantomUrl(medium: string): string {
  return `${PHANTOM_URL}?utm_source=pixl&utm_medium=${encodeURIComponent(medium)}&utm_campaign=phantom`;
}

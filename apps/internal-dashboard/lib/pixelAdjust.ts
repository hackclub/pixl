// Input checks and error wording for the manual pixel adjustment form.
//
// The ledger stores pixels as a Postgres bigint (adjust_user_pixels rounds the
// amount into a bigint). A typed amount such as 999999999999999999999999 parses
// as a JS number far past that range, and the database rejects it with
// "bigint out of range". Anything above Number.MAX_SAFE_INTEGER also can't be
// represented exactly on the way from the form, so it is refused up front with
// a clear message instead of reaching the database.

export const MAX_MANUAL_PIXELS = Number.MAX_SAFE_INTEGER;

export type WholePixelsResult = { ok: true; amount: number } | { ok: false; error: string };

// Parses the pixel amount typed into an adjustment form. Returns the rounded
// whole number, or a message to show the staff member.
export function parseWholePixels(raw: string): WholePixelsResult {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: "Enter a number of pixels." };
  const tooLarge: WholePixelsResult = {
    ok: false,
    error: `That's more pixels than the ledger can hold. The most you can enter is ${MAX_MANUAL_PIXELS.toLocaleString("en-US")}.`,
  };
  const value = Number(trimmed);
  // Very long digit strings (over ~308 digits) parse to Infinity. That is a
  // real number that is simply too big, not a typo, so say so.
  if (value === Infinity) return tooLarge;
  if (!Number.isFinite(value)) {
    return { ok: false, error: "Enter a whole number of pixels greater than 0." };
  }
  const n = Math.round(value);
  if (n > MAX_MANUAL_PIXELS) return tooLarge;
  if (n <= 0) {
    return { ok: false, error: "Enter a whole number of pixels greater than 0." };
  }
  return { ok: true, amount: n };
}

// Turns a database error from adjust_user_pixels into a message staff can act
// on. Raw Postgres text never reaches the page; it is logged by the caller.
export function adjustPixelsErrorMessage(dbMessage: string): string {
  if (/out of range/i.test(dbMessage)) {
    return "That amount is too large for the pixel ledger. Nothing was changed. Try a smaller number.";
  }
  if (/foreign key|violates/i.test(dbMessage)) {
    return "That player no longer exists. Nothing was changed. Refresh the page and pick them again.";
  }
  return "Couldn't adjust pixels. Nothing was changed. Try again in a moment. If it keeps failing, send the dev team the time and the player.";
}

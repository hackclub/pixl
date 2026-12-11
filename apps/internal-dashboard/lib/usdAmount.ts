// Parses a dollar amount typed or submitted by a person. Browsers submit
// "100.00" for a number input even when they display "100,00", but a text
// field, an autofill or a pasted value can still carry a decimal comma, and
// Number("100,00") is NaN. Returns cents-rounded dollars, or null when the
// text is not a plain non-negative amount.
export function parseUsdAmount(raw: unknown): number | null {
  let s = String(raw ?? "").trim().replace(/^\$\s*/, "").replace(/[\s ']/g, "");
  if (!s) return null;
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  if (lastComma !== -1 && lastDot !== -1) {
    // Both present: the later one is the decimal mark, the other groups thousands.
    const decimal = lastComma > lastDot ? "," : ".";
    const group = decimal === "," ? "." : ",";
    s = s.split(group).join("").replace(decimal, ".");
  } else if (lastComma !== -1) {
    // "1,234" is a thousands group (exactly three digits after one comma, and
    // nothing before it that looks like a decimal); anything else is a decimal comma.
    s = /^\d{1,3}(,\d{3})+$/.test(s) ? s.split(",").join("") : s.replace(",", ".");
  }
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const n = Math.round(Number(s) * 100) / 100;
  return Number.isFinite(n) ? n : null;
}

import { createHmac, timingSafeEqual } from "node:crypto";

// Server-enforced "preview, then confirm" for write tools. A model (or a
// prompt-injected page it read) can set any flag it likes, so the confirm step
// is a short-lived token the server issued on the preview and only accepts
// back for exactly the same action by the same person. It is single-use: the
// tag of an applied token is stamped into the ledger row and refused after.

export const CONFIRM_TTL_MS = 5 * 60_000;

export interface ConfirmBinding {
  slackId: string;
  userId: string;
  mode: string;
  amount: number;
  reason: string;
}

function mac(secret: string, b: ConfirmBinding, exp: number): string {
  // Domain separation: the signing secret is the shared session secret, so
  // the MAC input carries a protocol prefix that can never collide with a
  // session-cookie payload signed with the same key.
  return createHmac("sha256", secret)
    .update(`mcp-confirm:v1:${JSON.stringify([b.slackId, b.userId, b.mode, b.amount, b.reason, exp])}`)
    .digest("base64url");
}

export function signConfirm(secret: string, b: ConfirmBinding, nowMs: number): string {
  const exp = nowMs + CONFIRM_TTL_MS;
  return `${exp}.${mac(secret, b, exp)}`;
}

export function verifyConfirm(secret: string, token: string, b: ConfirmBinding, nowMs: number): boolean {
  const dot = token.indexOf(".");
  if (dot < 1) return false;
  const exp = Number(token.slice(0, dot));
  if (!Number.isSafeInteger(exp) || exp < nowMs || exp > nowMs + CONFIRM_TTL_MS) return false;
  const given = Buffer.from(token.slice(dot + 1));
  const want = Buffer.from(mac(secret, b, exp));
  return given.length === want.length && timingSafeEqual(given, want);
}

// Short stable id of a token, stamped into the ledger row to make it single-use.
export function confirmTag(token: string): string {
  return token.slice(token.indexOf(".") + 1, token.indexOf(".") + 17).replace(/[^A-Za-z0-9_-]/g, "x");
}

import { createHash, randomBytes } from "node:crypto";

// Pure helpers for staff MCP tokens (no DB, no Next) so they are unit-testable.
// A token is a bearer secret that belongs to one staff member. It carries no
// permissions of its own: lib/mcp/auth.ts re-resolves that person's role on
// every request.

export const TOKEN_PREFIX = "pxm_";
export const MAX_ACTIVE_TOKENS = 5;
export const DEFAULT_TTL_DAYS = 30;
export const MAX_TTL_DAYS = 90;
export const MAX_LABEL_LENGTH = 60;

// 32 random bytes, base64url: 43 characters, 256 bits of entropy.
const TOKEN_RE = /^pxm_[A-Za-z0-9_-]{43}$/;

export function generateToken(): string {
  return TOKEN_PREFIX + randomBytes(32).toString("base64url");
}

// The token is uniformly random with 256 bits of entropy, so a plain SHA-256
// is a sound at-rest form (nothing to brute force); no salt or KDF needed.
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function looksLikeToken(raw: string): boolean {
  return TOKEN_RE.test(raw);
}

// First characters only, so a person can tell their tokens apart in the list.
export function tokenPrefix(token: string): string {
  return token.slice(0, TOKEN_PREFIX.length + 4);
}

export function bearerFrom(header: string | null | undefined): string | null {
  if (!header) return null;
  const m = header.match(/^Bearer ([^\s]+)$/i);
  return m ? m[1]! : null;
}

export function cleanLabel(raw: unknown): string {
  return String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
    .trim()
    .slice(0, MAX_LABEL_LENGTH);
}

export function clampTtlDays(raw: unknown): number {
  const n = Math.trunc(Number(raw));
  if (!Number.isFinite(n) || n < 1) return DEFAULT_TTL_DAYS;
  return Math.min(n, MAX_TTL_DAYS);
}

export interface McpTokenRow {
  id: number;
  slack_id: string;
  label: string;
  prefix: string;
  created_at: string;
  expires_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

export type TokenState = "active" | "revoked" | "expired";

export function tokenState(
  row: Pick<McpTokenRow, "expires_at" | "revoked_at">,
  nowMs: number,
): TokenState {
  if (row.revoked_at) return "revoked";
  if (new Date(row.expires_at).getTime() <= nowMs) return "expired";
  return "active";
}

"use server";

import { revalidatePath } from "next/cache";
import { guardedAction } from "@/lib/guard";
import { createToken, revokeToken } from "@/lib/mcp/tokenStore";

// Staff MCP tokens. Anyone with a role may mint a token for themselves; it can
// never do more than they can in the dashboard (lib/mcp/auth.ts re-resolves
// their role on every call). The plaintext token is returned exactly once, to
// the browser that asked; only its hash is stored and the audit row records
// no token text.

export const createMcpToken = guardedAction(
  "mcp.token_create",
  "staff",
  async (access, label: string, ttlDays: number): Promise<{ ok: true; token: string } | { ok: false; error: string }> => {
    try {
      const { token } = await createToken(access.session.slackId, label, ttlDays);
      revalidatePath("/mcp");
      return { ok: true, token };
    } catch (e) {
      console.error("[mcp] token create failed", e instanceof Error ? e.message : e);
      return { ok: false, error: "Could not create the token. Try again; if it keeps failing, ask an owner to check the dashboard logs." };
    }
  },
);

export const revokeMcpToken = guardedAction(
  "mcp.token_revoke",
  "staff",
  async (access, id: number): Promise<{ ok: boolean }> => {
    if (!Number.isInteger(id) || id <= 0) return { ok: false };
    // Owners may revoke anyone's token; everyone else only their own.
    const ok = await revokeToken(id, access.session.slackId, access.isOwner);
    revalidatePath("/mcp");
    return { ok };
  },
);

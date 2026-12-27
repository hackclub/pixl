import type { ActionResult } from "./guarded-action-core";

/**
 * Awaits a Server Action called outside useAction. The call itself rejects
 * when the connection drops, which would skip the caller's cleanup and leave
 * its button stuck on "Working..."; this turns that into an ordinary failure.
 */
export async function settle<T>(call: Promise<ActionResult<T>>): Promise<ActionResult<T>> {
  try {
    return await call;
  } catch {
    return { ok: false, error: "network" };
  }
}

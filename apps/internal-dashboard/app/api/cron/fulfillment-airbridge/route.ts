import { NextResponse } from "next/server";
import { audit } from "@/lib/audit";
import { bearerMatches } from "@/lib/requestGuards";
import { refreshAirbridgeCache } from "@/lib/eligibility/airbridgeCache";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Scheduler-only endpoint; authenticated cache warm-up is safe before the
 * reader flag is enabled. Never require FULFILLMENT_SHIPS_SOURCE here.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ ok: false, error: "Cron secret not configured" }, { status: 503 });
  if (!bearerMatches(req.headers.get("authorization"), secret)) {
    await audit({ action: "cron.airbridge-fulfillment", result: "denied", actorType: "anonymous" }, req);
    return NextResponse.json({ ok: false }, { status: 401 });
  }
  try {
    const result = await refreshAirbridgeCache(60);
    // A few records failing upstream (a timed-out batch, one malformed record)
    // is normal and the cache keeps serving everything else, so that is a
    // partial success: 200 plus a warning. Only a run where nothing succeeded
    // is an error, and only that should page the scheduler.
    const allFailed = result.checked > 0 && result.errors >= result.checked;
    const partial = result.errors > 0 && !allFailed;
    if (partial)
      console.warn(`[cron:fulfillment-airbridge] partial refresh: ${result.errors}/${result.checked} records failed`);
    await audit({ action: "cron.airbridge-fulfillment", result: allFailed ? "error" : "ok",
      actorType: "service", actorId: "cron", meta: { ...result, partial } }, req);
    return NextResponse.json({ ok: !allFailed, partial, ...result }, { status: allFailed ? 503 : 200 });
  } catch (e) {
    const error = (e as Error).message;
    await audit({ action: "cron.airbridge-fulfillment", result: "error",
      actorType: "service", actorId: "cron", meta: { error } }, req);
    return NextResponse.json({ ok: false, error }, { status: 503 });
  }
}

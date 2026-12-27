import { NextResponse } from "next/server";
import { audit } from "@/lib/audit";
import { listNpsRows } from "@/lib/nps";
import { isWave } from "@/lib/npsMath";
import { reportHtml, statsHtml } from "@/lib/npsReport";
import { secretsEqual } from "@/lib/requestGuards";
import { createFixedWindowLimiter } from "@/proxy";

export const dynamic = "force-dynamic";

// A public, read-only copy of the NPS report (the same page as
// /api/nps/export/page-report?view=1) for people outside Pixl, such as
// organizers of other programs. This is the ONE route here that skips
// guardedRoute on purpose: the secret in the path is the whole credential.
//
// - Two links, each with its own secret: NPS_SHARE_TOKEN serves the full
//   report, NPS_SHARE_STATS_TOKEN serves the same page without what players
//   wrote (numbers only). A secret that is unset or under 32 chars is ignored,
//   so the route fails closed (404).
// - Rotating an env var kills that link at once, without touching the other.
// - A wrong token gets the same 404 as an unknown page, and is audited.
// - Only these two pages are served: no names, no Slack IDs (neither prints
//   them), dismissed answers left out, and nothing is ever written.
// - The report CSP in next.config.ts applies to this path, plus noindex,
//   no-store and no-referrer so the link does not leak or get cached.
const allow = createFixedWindowLimiter(10, 1000);

// Each link: its secret, the page it serves and a label for the audit row.
function links() {
  return [
    { secret: process.env.NPS_SHARE_TOKEN ?? "", build: reportHtml, label: "report" },
    { secret: process.env.NPS_SHARE_STATS_TOKEN ?? "", build: statsHtml, label: "stats" },
  ].filter((l) => l.secret.length >= 32);
}

const notFound = () =>
  new NextResponse("Not found.", { status: 404, headers: { "Cache-Control": "no-store" } });

export async function GET(request: Request, ctx: { params: Promise<{ token: string }> }): Promise<NextResponse> {
  const active = links();
  if (active.length === 0) return notFound();

  if (!allow()) {
    return new NextResponse("Too many requests.", {
      status: 429,
      headers: { "Cache-Control": "no-store", "Retry-After": "2" },
    });
  }

  const { token } = await ctx.params;
  // Check every secret (no early exit) so timing does not say which one matched.
  const matches = active.map((l) => ({ l, ok: secretsEqual(token, l.secret) }));
  const link = matches.find((m) => m.ok)?.l;
  if (!link) {
    await audit({ action: "api.nps.share", result: "denied", actorType: "anonymous" }, request);
    return notFound();
  }

  const wave = new URL(request.url).searchParams.get("wave");
  if (wave !== null && !isWave(wave)) return new NextResponse("Unknown month.", { status: 400 });

  const rows = (await listNpsRows()).filter((r) => !r.dismissed && (wave === null || r.wave === wave));
  await audit({ action: "api.nps.share", result: "ok", actorType: "anonymous", meta: { link: link.label, wave: wave ?? "all" } }, request);

  return new NextResponse(link.build(rows, wave ?? "all time"), {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Disposition": `inline; filename="pixl-nps-${link.label}.html"`,
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
      "Referrer-Policy": "no-referrer",
    },
  });
}

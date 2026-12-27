import { NextResponse } from "next/server";
import { audit } from "@/lib/audit";
import { listNpsRows } from "@/lib/nps";
import { isWave } from "@/lib/npsMath";
import { reportHtml } from "@/lib/npsReport";
import { secretsEqual } from "@/lib/requestGuards";
import { createFixedWindowLimiter } from "@/proxy";

export const dynamic = "force-dynamic";

// A public, read-only copy of the NPS report (the same page as
// /api/nps/export/page-report?view=1) for people outside Pixl, such as
// organizers of other programs. This is the ONE route here that skips
// guardedRoute on purpose: the secret in the path is the whole credential.
//
// - The secret is NPS_SHARE_TOKEN (64+ random chars). Unset or short means the
//   route does not exist (404), so it fails closed.
// - Rotating the env var kills every old link at once.
// - A wrong token gets the same 404 as an unknown page, and is audited.
// - Only the report is served: no names, no Slack IDs (reportHtml prints
//   neither), dismissed answers left out, and nothing is ever written.
// - The report CSP in next.config.ts applies to this path, plus noindex,
//   no-store and no-referrer so the link does not leak or get cached.
const allow = createFixedWindowLimiter(10, 1000);

const notFound = () =>
  new NextResponse("Not found.", { status: 404, headers: { "Cache-Control": "no-store" } });

export async function GET(request: Request, ctx: { params: Promise<{ token: string }> }): Promise<NextResponse> {
  const expected = process.env.NPS_SHARE_TOKEN ?? "";
  if (expected.length < 32) return notFound();

  if (!allow()) {
    return new NextResponse("Too many requests.", {
      status: 429,
      headers: { "Cache-Control": "no-store", "Retry-After": "2" },
    });
  }

  const { token } = await ctx.params;
  if (!secretsEqual(token, expected)) {
    await audit({ action: "api.nps.share", result: "denied", actorType: "anonymous" }, request);
    return notFound();
  }

  const wave = new URL(request.url).searchParams.get("wave");
  if (wave !== null && !isWave(wave)) return new NextResponse("Unknown month.", { status: 400 });

  const rows = (await listNpsRows()).filter((r) => !r.dismissed && (wave === null || r.wave === wave));
  await audit({ action: "api.nps.share", result: "ok", actorType: "anonymous", meta: { wave: wave ?? "all" } }, request);

  return new NextResponse(reportHtml(rows, wave ?? "all time"), {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Disposition": 'inline; filename="pixl-nps-report.html"',
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
      "Referrer-Policy": "no-referrer",
    },
  });
}

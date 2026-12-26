import { NextResponse } from "next/server";
import { guardedRoute } from "@/lib/guard";
import { listNpsRows } from "@/lib/nps";
import { EXPORT_KINDS, isExportKind } from "@/lib/npsExport";
import { isWave } from "@/lib/npsMath";

export const dynamic = "force-dynamic";

// The downloads on /nps. Owner-only because some files carry names next to
// answers. The kind is part of the path, so the audit row says which file left.
// ?wave=2026-12 narrows it to one month; dismissed answers are never included.
// The HTML versions open in the browser with ?view=1.
export const GET = guardedRoute<{ params: Promise<{ kind: string }> }>(
  "api.nps.export",
  "owner",
  async (_access, request, ctx): Promise<NextResponse> => {
    const { kind } = await ctx.params;
    if (!isExportKind(kind)) return new NextResponse("Unknown export.", { status: 404 });
    const query = new URL(request.url).searchParams;
    const wave = query.get("wave");
    if (wave !== null && !isWave(wave)) return new NextResponse("Unknown month.", { status: 400 });

    const rows = (await listNpsRows()).filter((r) => !r.dismissed && (wave === null || r.wave === wave));
    const spec = EXPORT_KINDS[kind];
    const name = `pixl-nps-${spec.file}-${wave ?? "all-time"}-${new Date().toISOString().slice(0, 10)}.${spec.ext}`;
    return new NextResponse(spec.build(rows, wave ?? "all time"), {
      headers: {
        "Content-Type": `${spec.type}; charset=utf-8`,
        // Only our own escaped HTML may open in the browser; the rest always download.
        "Content-Disposition": `${spec.ext === "html" && query.get("view") === "1" ? "inline" : "attachment"}; filename="${name}"`,
        "Cache-Control": "no-store",
      },
    });
  },
);

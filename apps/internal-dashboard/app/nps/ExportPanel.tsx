"use client";

import { useState } from "react";
import Icon from "@/app/_ui/Icon";
import { buttonClass } from "@/app/_ui/ui";
import type { ExportKind } from "@/lib/npsExport";

const TILES: { glyph: string; title: string; text: string; downloads: { kind: ExportKind; label: string }[]; copy?: ExportKind; page: ExportKind }[] = [
  {
    glyph: "photo",
    title: "Designed report",
    text: "Looks like this page, no names. For organizers of other programs.",
    downloads: [],
    page: "page-report",
  },
  {
    glyph: "list-bulleted",
    title: "All answers",
    text: "Every answer with name, Slack ID, ratings and what the player had done.",
    downloads: [{ kind: "answers-csv", label: "CSV" }, { kind: "answers-json", label: "JSON" }],
    page: "page-answers",
  },
  {
    glyph: "pie-chart",
    title: "Stats",
    text: "NPS, shares, score counts, ratings by area, groups and months.",
    downloads: [{ kind: "stats-csv", label: "CSV" }],
    page: "page-stats",
  },
  {
    glyph: "private",
    title: "Scores only",
    text: "Date, score and ratings. No names, no written answers.",
    downloads: [{ kind: "scores-csv", label: "CSV" }],
    page: "page-scores",
  },
  {
    glyph: "message",
    title: "Written feedback",
    text: "Reasons and ideas, lowest scores first. No names.",
    downloads: [{ kind: "comments", label: "Markdown" }],
    copy: "comments",
    page: "page-comments",
  },
  {
    glyph: "slack",
    title: "Short summary",
    text: "A few lines ready to paste into Slack.",
    downloads: [{ kind: "summary", label: "Markdown" }],
    copy: "summary",
    page: "page-summary",
  },
];

async function copyFrom(url: string): Promise<void> {
  const text = fetch(url, { cache: "no-store" }).then((res) => {
    if (!res.ok) throw new Error(`export failed: ${res.status}`);
    return res.text();
  });
  // Safari only allows a clipboard write started inside the click, so hand it
  // the promise instead of awaiting the download first.
  if (typeof ClipboardItem !== "undefined") {
    await navigator.clipboard.write([new ClipboardItem({ "text/plain": text.then((t) => new Blob([t], { type: "text/plain" })) })]);
  } else {
    await navigator.clipboard.writeText(await text);
  }
}

function CopyButton({ href }: { href: string }) {
  const [state, setState] = useState<"idle" | "busy" | "done" | "failed">("idle");
  async function onClick() {
    setState("busy");
    try {
      await copyFrom(href);
      setState("done");
    } catch {
      setState("failed");
    }
    window.setTimeout(() => setState("idle"), 2000);
  }
  const label = { idle: "Copy", busy: "Copying...", done: "Copied", failed: "Could not copy" }[state];
  return (
    <button type="button" className={buttonClass("cream", "sm")} onClick={onClick} disabled={state === "busy"}>
      <span key={state} className="nps-swap">
        <Icon glyph={state === "done" ? "copy-check" : "copy"} size={16} />
        {label}
      </span>
    </button>
  );
}

export function ExportPanel({ wave }: { wave: string | null }) {
  const href = (kind: ExportKind) => `/api/nps/export/${kind}${wave ? `?wave=${wave}` : ""}`;
  return (
    <ul className="nps-exports">
      {TILES.map((t, i) => (
        <li key={t.title} className="nps-export" style={{ "--i": i } as React.CSSProperties}>
          <span className="nps-export-icon" aria-hidden>
            <Icon glyph={t.glyph} size={24} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="font-bold">{t.title}</div>
            <p className="hc-caption m-0 text-xs">{t.text}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {t.copy && <CopyButton href={href(t.copy)} />}
            {t.downloads.map((d) => (
              <a key={d.kind} className={buttonClass("outline", "sm")} href={href(d.kind)} download>
                <Icon glyph="download" size={16} />
                {d.label}
              </a>
            ))}
            {/* PDF opens the page with the print dialog up. */}
            <a
              className={buttonClass(t.page === "page-report" ? "primary" : "outline", "sm")}
              href={`${href(t.page)}${wave ? "&" : "?"}view=1#print`}
              target="_blank"
              rel="noopener"
            >
              <Icon glyph="external" size={16} />
              PDF
            </a>
            <a className={buttonClass("outline", "sm")} href={href(t.page)} download>
              <Icon glyph="download" size={16} />
              HTML
            </a>
          </div>
        </li>
      ))}
    </ul>
  );
}

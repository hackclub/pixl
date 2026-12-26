// The HTML version of each NPS export: a self-contained file that looks like
// the dashboard's NPS page, animates on screen and prints cleanly to PDF. Only
// answersHtml carries names; the rest can be handed to organizers of other
// programs. Written answers appear as players typed them; every data string
// goes through esc(). The only thing fetched is the font from Hack Club's CDN.
import {
  BAND_GROUPS,
  NPS_AREAS,
  averageRatings,
  bucketProfiles,
  bucketShares,
  commentRate,
  npsBucket,
  npsByBand,
  npsBySegment,
  npsScore,
  roundedMedian,
  scoreDistribution,
  waveTrend,
  weakestSegment,
  type NpsBucket,
  type NpsRow,
} from "./npsMath";

// The only script in the file. next.config.ts allows exactly this one by hash
// on the report URL (lib/securityWiring.test.ts keeps the two in step). It
// opens the print dialog for the dashboard's PDF link (#print), and lets
// charts further down grow when they scroll into view.
export const REPORT_SCRIPT = `if(location.hash==="#print")document.fonts.ready.then(function(){window.print()});
if("IntersectionObserver" in window&&!matchMedia("(prefers-reduced-motion: reduce)").matches){
var seen=new IntersectionObserver(function(entries){entries.forEach(function(e){if(!e.isIntersecting)return;e.target.classList.replace("wait","go");seen.unobserve(e.target)})},{rootMargin:"0px 0px -60px 0px"});
document.querySelectorAll("section").forEach(function(el){if(el.getBoundingClientRect().top<innerHeight-60){el.classList.add("go")}else{el.classList.add("wait");seen.observe(el)}})}`;

const FONTS = "https://assets.hackclub.com/fonts/Phantom_Sans_0.7";
const LOGO = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAANgAAAD8CAIAAACaf/2aAAAH8klEQVR4Aezcvc5kxRGH8dWGDp16I1u+ABICBzizfAXOnDvzBRByBZs5RSsLyQEJV2AySJBICBAkQEq2pLBDgHS078z7dk1/VZ0f6kF75nRXVz3/RxuN9vnrH78MrJ8/+0tgBS5y5CQEnj/zHwIbECDiBiFo4dkzIrJgCwJE3CIGTRCRA1sQqCPiFjg1ESVAxCg557oSIGJXnIpFCRAxSs65rgSI2BWnYlECRIySc64rASJ2xdml2CmLEPGUse83NBH3y+SUHRHxlLHvNzQR98vklB0R8ZSx7zf08999/a/Aig0SuOjNkRd/+qv1G4EY+UWnGq71N2IDLFvHESDiOLYqNxAgYgMsW8cRIOI4tio3ECBiAyxbxxEg4ji2KjcQ2FzEhklsTU2AiKnjq9M8EetkmXoSIqaOr07zRKyTZepJiJg6vjrNE3FSlq65TYCIt/l4O4kAESeBds1tAkS8zcfbSQSIOAm0a24TeP7Tn/8TWLeLXnv703//Fljf//PfJdc1Sre//+2n2k1/uF1zh7f+RtwhhVQ9jGmWiGO4qtpIgIiNwGwfQ4CIY7iq2kiAiI3AbB9DgIhjuKraSICIjcBsH0NghYhjJlE1NQEipo6vTvNErJNl6kmImDq+Os0TsU6WqSchYur46jRPxHuydLYbASJ2Q6nQPQSIeA89Z7sRIGI3lArdQyAo4u///lVgxRr98OOPA+vFq5fTVmyu2M/OY3d98fmngRW7K3YqKGLsMqcQuEaAiNfInOv75dMScXkEGrgQIOKFgs9yAkRcHoEGLgSIeKHgs5wAEZdHoIELASJeKPgsJ9BNxOWTaCA1ASKmjq9O80Ssk2XqSYiYOr46zROxTpapJyFi6vjqNE/Et7L0xQoCRFxB3Z1vESDiW0h8sYIAEVdQ//XOwM/O3xz59eik/wV+1P3mSKw5Isa4OdWZABE7A1UuRoCIMW4pTmVqkoiZ0ircKxELh5tpNCJmSqtwr0QsHG6m0YiYKa3CvRKxcLiZRrstYqZJ9JqaABFTx1eneSLWyTL1JERMHV+d5olYJ8vUkxAxdXx1mj+LiHUSKzoJEYsGm22sBCL+4w9/DKzYv1AdO/Vh6F/5fv/1d4GVTbCn9ptAxKeOYl9mAkTMnF6h3olYKMzMoxAxW3pF+yVi0WCzjUXEbIkV7ZeIRYPNNhYRsyVWtF8iFg0221hEzJZYnX4PkxDxgMPDKgJEXEXevQcCRDzg8LCKABFXkXfvgQARDzg8rCJAxFXk3XsgkFrEwyQeUhNIIOL/fvg2sF68ejltBX5o/eZIzJtPPvogsGJ3zTyVQMSZONy1igARV5F374EAEQ84PKwiQMRV5N17IEDEA45VD+4lIge2IEDELWLQBBE5sAUBIm4RgyaIyIEtCBBxixjqNBGdhIhRcs51JUDErjgVixIgYpScc10JELErTsWiBIgYJedcVwJE7IpTsSiB/USMTtLlXODHz5OPdBlzwyJE3DCUM7ZExDOmvuHMRNwwlDO2RMQzpr7hzETcMJQztkTEcamr3ECAiA2wbB1HgIjj2KrcQICIDbBsHUeAiOPYqtxAgIgNsGwdR4CI49jWqTxhEiJOgOyKxwkQ8XFGdkwgQMQJkF3xOAEiPs7IjgkEiDgBsiseJ0DExxmddsc7774XWDFck0SMNefUeQgQ8TxZbz0pEbeO5zzNEfE8WW89KRG3juc8zRHxPFlvPSkRG+OxfQwBIo7hqmojASI2ArN9DAEijuGqaiMBIjYCs30MASKO4apqIwEiNgKrs32vSYi4Vx6n7YaIp41+r8GJuFcep+2GiKeNfq/Bibgsj8CPnycfmYmGiDNpu+sqgXtEvFrUCwRaCRCxlZj9QwgQcQhWRVsJELGVmP1DCBBxCFZFWwkQsZWY/UMIEPGC1Wc5ASIuj0ADFwJEvFDwWU6AiMsj0MCFABEvFHyWEyDi8gg0cCFAxAuFOp+0kxAxbXS1GidirTzTTkPEtNHVanyqiC9evQys919/F1i1Yqo/zVQR6+M0YZQAEaPknOtK4C0Ru1ZXDIEnEiDiE0HZNpYAEcfyVf2JBIj4RFC2jSVAxLF8VX8iASI+EZRtYwkUFnEsONX7EiBiX56qBQkQMQjOsb4EiNiXp2pBAkQMgnOsLwEi9uWpWpAAEYPgZh47w11EPEPKCWYkYoKQztBiUMTvv/n/tPXJRx9MW2eIfM8ZgyLuOYyu8hIgYt7sSnVOxFJx7j7M9f6IeJ2NNxMJEHEibFddJ0DE62y8mUiAiBNhu+o6ASJeZ+PNRAJEnAjbVdcJZBPx+iTepCZAxNTx1WmeiHWyTD0JEVPHV6d5ItbJMvUkREwdX53mibgqS/ceCBDxgMPDKgJEXEXevQcCRDzg8LCKABFXkXfvgQARDzg8rCJAxFXk69zbZRIidsGoyL0EiHgvQee7ECBiF4yK3EuAiPcSdL4LASJ2wajIvQSIeC9B57sQ2ELELpMokpoAEVPHV6d5ItbJMvUkREwdX53miVgny9STEDF1fHWaJ2LXLBWLEkgg4jvvvldyRSOreS6BiDXBm+pIgIhHHp4WESDiIvCuPRIg4pGHp0UEiLgI/O7Xzu6PiLOJu+9BAkR8EIsvZxMg4mzi7nuQABEfxOLL2QSIOJu4+x4kQMQHsfhyNoFxIs6exH2pCRAxdXx1midinSxTT0LE1PHVaZ6IdbJMPQkRU8dXp/lfAAAA///s5zIsAAAABklEQVQDAOKsNxp3Ex+XAAAAAElFTkSuQmCC";

const QUOTES_PER_GROUP = 10;

const TONE: Record<NpsBucket, string> = { detractor: "var(--red)", passive: "var(--yellow)", promoter: "var(--green)" };
const LABEL: Record<NpsBucket, string> = { detractor: "Unhappy (0-6)", passive: "Neutral (7-8)", promoter: "Happy (9-10)" };

const esc = (v: unknown) =>
  String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const signed = (n: number | null) => (n === null ? "-" : n > 0 ? `+${n}` : String(n));
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const withUnit = (v: number | null, unit: string) => (v === null ? "-" : `${v}${unit}`);

const card = (title: string, body: string) => (body ? `<section><h2>${title}</h2>${body}</section>` : "");
const caption = (text: string) => `<p class="caption">${text}</p>`;

function stat(label: string, value: string | number, hint: string, tone = ""): string {
  return `<div class="stat ${tone}"><dt>${label}</dt><dd>${esc(value)}</dd><p>${hint}</p></div>`;
}

function shareBar(rows: NpsRow[]): string {
  const s = bucketShares(rows);
  const parts = [
    { b: "detractor", n: s.detractors, pct: s.pct.detractors },
    { b: "passive", n: s.passives, pct: s.pct.passives },
    { b: "promoter", n: s.promoters, pct: s.pct.promoters },
  ] as const;
  const bar = parts.filter((p) => p.n).map((p) => `<i style="flex:${p.n};background:${TONE[p.b]}"></i>`).join("");
  const legend = parts
    .map((p) => `<span><i style="background:${TONE[p.b]}"></i>${LABEL[p.b]} <b>${p.pct}%</b> <small>(${p.n})</small></span>`)
    .join("");
  return `<div class="share gx">${bar}</div><div class="legend">${legend}</div>`;
}

function columns(rows: NpsRow[]): string {
  const counts = scoreDistribution(rows);
  const max = Math.max(1, ...counts);
  const cols = counts
    .map((n, score) => {
      const height = n ? `max(4px,${(n / max) * 82}%)` : "0";
      return `<li title="${plural(n, "answer")} gave ${score}"><b>${n || ""}</b><i class="gy" style="height:${height};background:${TONE[npsBucket(score)]};--d:${score * 45}ms"></i></li>`;
    })
    .join("");
  return `<ol class="cols">${cols}</ol><div class="axis">${counts.map((_, score) => `<span>${score}</span>`).join("")}</div>`;
}

// NPS as a bar from a middle line: right is positive, left is negative.
function swing(items: { label: string; n: number; nps: number | null; low?: boolean }[]): string {
  return items
    .map((i) => {
      const v = i.nps ?? 0;
      const fill = v === 0 ? "" : `<i class="gx ${v > 0 ? "up" : "down"}" style="width:${Math.abs(v) / 2}%"></i>`;
      return `<div class="row${i.low ? " low" : ""}"><span>${esc(i.label)}</span><div class="track mid">${fill}</div><em><b>${signed(i.nps)}</b> <small>(${i.n})</small></em></div>`;
    })
    .join("");
}

function ratingBars(rows: NpsRow[]): string {
  return averageRatings(rows)
    .filter((a) => a.avg !== null)
    .map(
      (a) =>
        `<div class="row"><span>${esc(a.label)}</span><div class="track"><i class="gx" style="width:${(a.avg! / 5) * 100}%"></i></div><em><b>${a.avg}</b> <small>/ 5 (${a.n})</small></em></div>`,
    )
    .join("");
}

function groupTable(rows: NpsRow[]): string {
  const body = npsBySegment(rows)
    .filter((s) => s.n > 0)
    .map(
      (s) =>
        `<tr><td>${esc(s.label)}</td><td class="mono">${s.n}</td><td class="mono"><b>${signed(s.nps)}</b>${s.low ? ' <span class="badge">few answers</span>' : ""}</td></tr>`,
    )
    .join("");
  return body && `<div class="scroll"><table><thead><tr><th>Group</th><th>Answers</th><th>NPS</th></tr></thead><tbody>${body}</tbody></table></div>`;
}

function standsOut(rows: NpsRow[]): string {
  const items: string[] = [];
  const weakest = weakestSegment(rows);
  if (weakest) {
    items.push(`<b>${esc(weakest.label)}</b> has NPS ${signed(weakest.nps)}. That is ${Math.abs(weakest.gap)} points below everyone (${weakest.n} answers).`);
  }
  const lowest = averageRatings(rows).filter((a) => a.avg !== null).sort((a, b) => a.avg! - b.avg!)[0];
  if (lowest) items.push(`Lowest-rated area: <b>${esc(lowest.label)}</b>, ${lowest.avg} out of 5 (${plural(lowest.n, "rating")}).`);
  const review = bucketProfiles(rows).find((p) => p.key === "review");
  if (review && review.promoter !== null && review.detractor !== null) {
    items.push(`Unhappy players waited ${review.detractor}h for a review. Happy players waited ${review.promoter}h.`);
  }
  return items.length ? `<ul>${items.map((i) => `<li>${i}</li>`).join("")}</ul>` : "";
}

function answers(rows: NpsRow[]): string {
  return (["promoter", "passive", "detractor"] as const)
    .map((bucket) => {
      const written = rows
        .filter((r) => npsBucket(r.score) === bucket && (r.reason.trim() || r.fixText.trim()))
        .sort((a, b) => b.reason.length + b.fixText.length - (a.reason.length + a.fixText.length));
      if (written.length === 0) return "";
      const items = written
        .slice(0, QUOTES_PER_GROUP)
        .map((r) => `<li>${badge(r.score)}${words(r)}</li>`)
        .join("");
      const more = written.length - QUOTES_PER_GROUP;
      return `<h3>${LABEL[bucket]}</h3><ul class="answers">${items}</ul>${more > 0 ? caption(`${more} more not shown.`) : ""}`;
    })
    .join("");
}

// Colors, radii and type mirror .admin-shell in app/_ui/admin.css (a test
// checks every hex here still exists there).
const CSS = `
@font-face{font-family:"Phantom Sans";src:url(${FONTS}/Regular.woff2) format("woff2");font-weight:400;font-display:swap}
@font-face{font-family:"Phantom Sans";src:url(${FONTS}/Bold.woff2) format("woff2");font-weight:700;font-display:swap}
:root{--bg:#f9fafc;--surface:#ffffff;--sunken:#eef1f5;--border:#e0e6ed;--border-strong:#cfd6df;--text:#1f2d3d;--muted:#8492a6;--red:#ec3750;--orange:#ff8c37;--yellow:#f1c40f;--green:#33d6a6;--cyan:#5bc0de;--mono:"JetBrains Mono",ui-monospace,Menlo,Consolas,monospace;--spring:cubic-bezier(.34,1.56,.64,1);--out:cubic-bezier(.2,.8,.2,1)}
@media screen and (prefers-color-scheme:dark){:root{--bg:#131418;--surface:#17171d;--sunken:#121217;--border:#26262d;--border-strong:#34343c;--text:#f4f4f6}}
*{box-sizing:border-box;margin:0;padding:0}
body{background:var(--bg);color:var(--text);font:15px/1.5 "Phantom Sans",system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.topbar{position:sticky;top:0;z-index:2;background:color-mix(in srgb,var(--bg) 82%,transparent);backdrop-filter:saturate(180%) blur(16px);border-bottom:1px solid var(--border)}
.topbar div{max-width:1100px;margin:0 auto;padding:10px 24px;display:flex;align-items:center;gap:8px;font-weight:700}
.topbar img{width:24px;height:28px}
main{max-width:1100px;margin:0 auto;padding:32px 24px 64px;display:flex;flex-direction:column;gap:24px}
h1{font-size:26px;line-height:1.15;letter-spacing:-.009em}
h2{font-size:16px;line-height:1.2;margin-bottom:14px}
h3{font-size:14px;margin:18px 0 4px}
h3:first-of-type{margin-top:0}
b{font-weight:700}
small{font-size:inherit;font-weight:400;color:var(--muted)}
.intro p{max-width:70ch;color:var(--muted);margin-top:4px}
.caption{font-size:12px;color:var(--muted);margin-top:12px}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px}
.stat,section{background:var(--surface);border:1px solid var(--border);border-radius:8px}
.stat{padding:14px 16px;animation:rise .34s var(--out) backwards}
.stat:nth-child(2){animation-delay:40ms}.stat:nth-child(3){animation-delay:80ms}.stat:nth-child(4){animation-delay:120ms}.stat:nth-child(5){animation-delay:160ms}
.stat dt{font:700 11px var(--mono);letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}
.stat dd{font:700 30px/1 var(--mono);font-variant-numeric:tabular-nums;margin:10px 0}
.stat p{font-size:12px;line-height:1.45;color:var(--muted)}
.stat.success dd{color:var(--green)}.stat.warning dd{color:var(--orange)}.stat.danger dd{color:var(--red)}
section{padding:20px;animation:rise .38s var(--out) .12s backwards}
section>ul{padding-left:20px}
section>ul li+li{margin-top:8px}
.share{display:flex;gap:2px;height:32px;border-radius:6px;overflow:hidden;background:var(--sunken)}
.legend{display:flex;flex-wrap:wrap;gap:8px 24px;margin-top:12px;font-size:14px}
.legend i{display:inline-block;width:12px;height:12px;border-radius:2px;margin-right:8px;vertical-align:-1px}
.cols{display:flex;gap:4px;height:176px;list-style:none;border-bottom:1px solid var(--border-strong)}
.cols li{flex:1;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;gap:4px}
.cols b{font:400 12px var(--mono)}
.cols i{width:100%;border-radius:6px 6px 0 0;transform-origin:bottom}
.axis{display:flex;gap:4px;margin-top:6px}
.axis span{flex:1;text-align:center;font:12px var(--mono);color:var(--muted)}
.row{display:grid;grid-template-columns:minmax(0,15rem) 1fr 7rem;gap:12px;align-items:center;margin-bottom:10px;font-size:14px}
.row>span{color:var(--muted)}
.row em{font:normal 14px var(--mono)}
.row.low{opacity:.5}
.track{position:relative;height:20px;border-radius:6px;background:var(--sunken);overflow:hidden}
.track i{position:absolute;top:0;bottom:0;left:0;border-radius:6px;background:var(--cyan)}
.track.mid::after{content:"";position:absolute;left:50%;top:0;bottom:0;width:1px;background:var(--border-strong)}
.track.mid i.up{left:50%;background:var(--green)}
.track.mid i.down{left:auto;right:50%;background:var(--red)}
.gx{transform-origin:left}.gx.down{transform-origin:right}
.pair{display:grid;grid-template-columns:repeat(auto-fit,minmax(380px,1fr));gap:24px}
.pair .row{grid-template-columns:7rem 1fr 6rem}
.scroll{overflow-x:auto}
table{width:100%;border-collapse:collapse;text-align:left;font-size:14px}
th,td{text-align:left;padding:10px 16px;border-bottom:1px solid var(--border)}
th{font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);background:var(--sunken)}
tr:last-child td{border-bottom:0}
.mono{font-family:var(--mono)}
.badge{--tone:var(--muted);display:inline-block;border-radius:4px;padding:2px 7px;font:700 11.5px var(--mono);color:color-mix(in srgb,var(--tone) 70%,var(--text));background:color-mix(in srgb,var(--tone) 14%,transparent);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--tone) 28%,transparent)}
.badge.promoter{--tone:var(--green)}.badge.passive{--tone:var(--yellow)}.badge.detractor{--tone:var(--red)}
.answers{list-style:none;padding:0}
.answers li{margin:0;padding:12px 0;border-bottom:1px solid var(--border-strong);break-inside:avoid}
.answers li:last-child{border-bottom:0}
.answers p{margin-top:4px;white-space:pre-wrap;overflow-wrap:anywhere}
.wait .gx{transform:scaleX(0)}.wait .gy{transform:scaleY(0)}
.go .gx{animation:widen .9s var(--out) .1s backwards}
.go .gy{animation:tall .6s var(--spring) var(--d) backwards}
.go .badge{animation:pop .32s var(--spring) .12s backwards}
@keyframes rise{from{opacity:0;transform:translateY(8px)}}
@keyframes widen{from{transform:scaleX(0)}}
@keyframes tall{from{transform:scaleY(0)}}
@keyframes pop{from{opacity:0;transform:scale(.8)}}
@media (max-width:640px){
main{padding:20px 12px 40px}
.pair{grid-template-columns:1fr}
.row,.pair .row{grid-template-columns:1fr 6rem;gap:4px 10px}
.row>span{grid-column:1/-1}
}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
@page{margin:12mm}
@media print{
*{animation:none!important;transition:none!important}
.wait .gx,.wait .gy{transform:none}
body{background:var(--surface);font-size:12px}
.topbar{position:static}
main{padding:16px 0;gap:14px}
section,.stat{break-inside:avoid}
.stats{grid-template-columns:repeat(5,1fr);gap:8px}
.stat{padding:10px}
.stat dt{font-size:9px}
.stat dd{font-size:22px;margin:6px 0}
.stat p{font-size:10px}
section.long{break-inside:auto}
.pair{grid-template-columns:1fr 1fr;gap:14px}
.pair .row{grid-template-columns:5rem 1fr 4.5rem}
}`;

const ABOUT = "Pixl is a Hack Club You Ship, We Ship program built around a pixel-art multiplayer game.";

// The shell every export shares. With no answers there is nothing to lay out,
// so body() is only called when there is something to show.
function htmlDoc(title: string, intro: string[], rows: NpsRow[], scope: string, now: Date, body: () => string): string {
  const day = now.toLocaleDateString("en-US", { dateStyle: "long", timeZone: "UTC" });
  const when = `${esc(scope === "all time" ? "All months" : scope)}, made on ${esc(day)}.`;
  const content = rows.length ? body() : card("No answers yet", `<p>Nobody has answered for ${esc(scope)}, so there is nothing to show.</p>`);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Pixl ${title}, ${esc(scope)}</title>
<style>${CSS}</style>
</head>
<body>
<header class="topbar"><div><img src="${LOGO}" alt="">Pixl</div></header>
<main>
<div class="intro"><h1>${title}</h1>${[when, ...intro].map((p) => `<p>${p}</p>`).join("")}</div>
${content}
</main>
<script>${REPORT_SCRIPT}</script>
</body>
</html>
`;
}

const average = (rows: NpsRow[]) => (rows.reduce((s, r) => s + r.score, 0) / rows.length).toFixed(1);

function headline(rows: NpsRow[]): string {
  const score = npsScore(rows)!;
  const shares = bucketShares(rows);
  const tone = score >= 30 ? "success" : score >= 0 ? "warning" : "danger";
  const tiles = [
    stat("NPS", signed(score), "Happy players minus unhappy ones. Goes from -100 to +100.", tone),
    stat("Answers", rows.length, "Survey answers counted"),
    stat("Average score", average(rows), "Out of 10"),
    stat("Happy players", `${shares.pct.promoters}%`, plural(shares.promoters, "answer"), "success"),
    stat("Unhappy players", `${shares.pct.detractors}%`, plural(shares.detractors, "answer"), "danger"),
  ].join("");
  return `<dl class="stats">${tiles}</dl>`;
}

function statSections(rows: NpsRow[]): string {
  const written = commentRate(rows);
  const withTicket = Math.round((rows.filter((r) => r.tickets > 0).length / rows.length) * 100);
  const months = waveTrend(rows);
  const context = [
    stat("Hours shipped", withUnit(roundedMedian(rows.map((r) => r.hackatimeHours)), "h"), "Typical hours logged on Hackatime before answering"),
    stat("Review wait", withUnit(roundedMedian(rows.map((r) => r.avgReviewWaitHours)), "h"), "Typical wait from shipping to the first review"),
    stat("Delivery time", withUnit(roundedMedian(rows.map((r) => r.avgFulfilDays)), "d"), "Typical days from order to delivery"),
    stat("Opened a ticket", `${withTicket}%`, "Players who opened a help ticket before answering"),
    stat("Wrote something", written === null ? "-" : `${written}%`, "Players who wrote a reason or an idea"),
  ].join("");
  // A chart nobody falls into says nothing to an outside reader.
  const bands = BAND_GROUPS.map((g) => ({ title: g.title.toLowerCase(), results: npsByBand(rows, g) }))
    .filter((g) => g.results.some((b) => b.n > 0))
    .map((g) => card(`NPS by ${esc(g.title)}`, swing(g.results)))
    .join("");
  const groups = groupTable(rows);
  return [
    headline(rows),
    `<dl class="stats">${context}</dl>`,
    card("What stands out", standsOut(rows)),
    card("Happy, neutral and unhappy", shareBar(rows)),
    card("How people scored", columns(rows)),
    card("Rating by area", ratingBars(rows)),
    card("NPS by group", groups && groups + caption("A player can be in more than one group. With under 5 answers the number jumps around.")),
    `<div class="pair">${bands}</div>`,
    months.length > 1 ? card("NPS by month", swing(months.map((m) => ({ label: m.wave, n: m.n, nps: m.nps })))) : "",
  ].join("\n");
}

const longCard = (title: string, body: string) => `<section class="long"><h2>${title}</h2>${body}</section>`;

const words = (r: NpsRow) => {
  const reason = r.reason.trim() && `<p>${esc(r.reason.trim())}</p>`;
  const idea = r.fixText.trim() && `<p><small>Idea for next time: </small>${esc(r.fixText.trim())}</p>`;
  return reason + idea;
};

const badge = (score: number) => `<span class="badge ${npsBucket(score)}">${score} / 10</span>`;

const NO_NAMES = "It has no names; written answers appear as players typed them.";
const SHARED = `This is shared with program organizers, so please don't post it publicly. ${NO_NAMES}`;

export function reportHtml(rows: NpsRow[], scope: string, now: Date = new Date()): string {
  return htmlDoc("NPS report", [ABOUT, SHARED], rows, scope, now, () => {
    const said = answers(rows);
    return statSections(rows) + (said && longCard("What players wrote", said));
  });
}

export function statsHtml(rows: NpsRow[], scope: string, now: Date = new Date()): string {
  return htmlDoc("NPS stats", [ABOUT, "Numbers only, no names and nothing players wrote."], rows, scope, now, () => statSections(rows));
}

export function summaryHtml(rows: NpsRow[], scope: string, now: Date = new Date()): string {
  return htmlDoc("NPS summary", [ABOUT], rows, scope, now, () =>
    [headline(rows), card("Happy, neutral and unhappy", shareBar(rows)), card("Rating by area", ratingBars(rows))].join("\n"),
  );
}

export function scoresHtml(rows: NpsRow[], scope: string, now: Date = new Date()): string {
  return htmlDoc("NPS scores", [ABOUT, "Every score, without names or written answers."], rows, scope, now, () => {
    const head = ["Date", "Score", ...NPS_AREAS.map((a) => a.label)].map((h) => `<th>${esc(h)}</th>`).join("");
    const body = rows
      .map((r) => {
        const ratings = NPS_AREAS.map((a) => `<td class="mono">${esc(r.ratings[a.key] ?? "-")}</td>`).join("");
        return `<tr><td class="mono">${esc(r.createdAt.slice(0, 10))}</td><td>${badge(r.score)}</td>${ratings}</tr>`;
      })
      .join("");
    return longCard("Every score", `<div class="scroll"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>${caption("Area ratings are out of 5 and optional.")}`);
  });
}

export function commentsHtml(rows: NpsRow[], scope: string, now: Date = new Date()): string {
  return htmlDoc("NPS written feedback", [ABOUT, `Lowest scores first. ${NO_NAMES}`], rows, scope, now, () => {
    const items = rows
      .filter((r) => r.reason.trim() || r.fixText.trim())
      .sort((a, b) => a.score - b.score)
      .map((r) => `<li>${badge(r.score)}${words(r)}</li>`)
      .join("");
    return items ? longCard("What players wrote", `<ul class="answers">${items}</ul>`) : card("Nothing written yet", "<p>Nobody has written a reason or an idea.</p>");
  });
}

// The one export with names. It stays inside Pixl staff.
export function answersHtml(rows: NpsRow[], scope: string, now: Date = new Date()): string {
  return htmlDoc("NPS answers", ["Every answer with names and Slack IDs. For Pixl staff only, don't pass it on."], rows, scope, now, () => {
    const items = rows
      .map((r) => {
        const who = `<b>${esc(r.name ?? "Unknown player")}</b> <small class="mono">${esc(r.slackId ?? "")}</small> <small>${esc(r.createdAt.slice(0, 10))}</small>`;
        const ratings = NPS_AREAS.filter((a) => r.ratings[a.key] !== undefined).map((a) => `${esc(a.label)} ${esc(r.ratings[a.key])}/5`);
        const activity = [
          `${plural(r.shipped, "project")} shipped`,
          `${Math.round(r.hackatimeHours * 10) / 10}h on Hackatime`,
          plural(r.orders, "shop order"),
          plural(r.tickets, "help ticket"),
          ...(r.isStaff ? ["staff"] : []),
        ];
        return `<li>${badge(r.score)} ${who}${words(r)}<p><small>${[...ratings, ...activity].join(", ")}</small></p></li>`;
      })
      .join("");
    return longCard("Every answer", `<ul class="answers">${items}</ul>`);
  });
}

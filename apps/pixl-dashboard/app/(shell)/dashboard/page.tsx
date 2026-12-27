import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { config } from "@/app/_generated/config";
import { badgeVariants, buttonVariants, pageSub, pageTitle } from "@/components/ui/primitives";
import { cn } from "@/lib/cn";
import { PHANTOM_DATES, phantomUrl } from "@/lib/phantom";
import { creationClosed } from "../projects/countdown";
import { publicQueueStats } from "@/lib/queue-stats";
import { serverApi } from "@/lib/server-api";
import {
  IN_REVIEW,
  barTrial,
  formatHours,
  levelBarCells,
  linkedSeconds,
  nextStep,
  shippedSeconds,
  type HackatimeStats,
  type Project,
  type Trial,
} from "./lib";

const PAGE_TITLE = "Dashboard";
const TITLE = `Pixl · ${PAGE_TITLE}`;
const DESCRIPTION = "Your Pixl status at a glance: level, Pixels, Restoration Energy and what's next.";
const URL = `${config.urls.site}/dashboard`;
const IMAGE = `${config.urls.site}/dashboard/og.png`;

export const metadata: Metadata = {
  title: PAGE_TITLE,
  description: DESCRIPTION,
  alternates: { canonical: URL },
  openGraph: {
    type: "website",
    siteName: "Pixl",
    title: TITLE,
    description: DESCRIPTION,
    url: URL,
    images: [{ url: IMAGE, width: 1200, height: 630 }],
  },
  twitter: {
    card: "summary_large_image",
    title: TITLE,
    description: DESCRIPTION,
    images: [IMAGE],
  },
};

interface Wallet {
  pixels: number;
  re: number;
  approvedHours: number;
  level: number;
  reForNextLevel: number;
  maxLevel: number;
  /** Not sent by apps/server yet; when it is, the level bar measures within the current level. */
  reForCurrentLevel?: number;
  /** Live Beacon projects this player owns. */
  beaconProjects?: number;
  /** Beacon-locked shop items they can still claim. */
  beaconUnlocks?: number;
  /** Unlocks already spent on items they own. */
  beaconSpent?: number;
}
interface Notification {
  body?: string;
  title?: string;
  read: boolean;
  created_at: string;
}

interface ActiveEvent {
  id?: number | string;
  type: string;
  name: string;
  progress?: number;
  target?: number;
  bonus_pct?: number;
  reward?: number;
}

interface QueueSummary {
  queue?: { total?: number };
}

const STATUS_LABEL: Record<string, string> = {
  draft: "DRAFT",
  shipped: "IN REVIEW",
  second_review: "IN REVIEW",
  fraud_review: "IN REVIEW",
  approved: "APPROVED",
  needs_changes: "NEEDS WORK",
  rejected: "REJECTED",
};

const TAG_TONE: Record<string, string> = {
  draft: "bg-transparent text-ink border-faint",
  approved: "bg-good text-btn-ink border-stroke",
  shipped: "bg-gold text-btn-ink border-stroke",
  second_review: "bg-gold text-btn-ink border-stroke",
  fraud_review: "bg-gold text-btn-ink border-stroke",
  needs_changes: "bg-bad text-btn-ink border-stroke",
  rejected: "bg-bad text-btn-ink border-stroke",
};

const hoursBig = "font-pixel text-[32px] leading-[1.05] tracking-[.4px] text-ink tabular-nums";
const hoursSub = "mt-1 text-sm leading-[1.4] text-dim";
const panel = "min-w-0 border-2 border-stroke bg-panel";
const panelHTitle = "font-pixel text-base tracking-[.5px] text-ink";
const quiet = "text-[13.5px] leading-[1.5] text-faint";
const rack = "on-dark min-w-0 border-2 border-[var(--rack-stroke)] bg-[var(--rack-bg)] px-5 py-4 text-[var(--rack-ink)]";
const rackRule = "border-[var(--rack-stroke)]";
const rackLabel = "font-pixel text-[11px] uppercase tracking-[.3px] text-[var(--rack-ink)]";
const rackValue = "mt-1 font-sans text-[22px] font-bold leading-[1.15] tabular-nums text-[var(--rack-ink)]";
const rackSub = "mt-1 text-sm leading-[1.35] text-[var(--rack-sub)]";

function timeAgo(iso: string): string {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (!isFinite(s)) return "";
  if (s < 90) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d ago`;
  return new Date(iso).toLocaleDateString();
}

export default async function DashboardPage() {
  const [wallet, projectsResp, notifsResp, htResp, questsResp, eventsResp, queueResp] = await Promise.all([
    serverApi<Wallet>("/api/profile/wallet"),
    serverApi<{ projects: Project[] }>("/api/projects"),
    serverApi<{ notifications: Notification[] }>("/api/notifications"),
    serverApi<{ stats: HackatimeStats | null }>("/api/hackatime/stats"),
    serverApi<{ quests: Trial[] }>("/api/sidequests"),
    serverApi<{ events: ActiveEvent[] }>("/api/events/active"),
    publicQueueStats<QueueSummary>(),
  ]);

  const list = (projectsResp?.projects ?? []).filter((p) => p.is_owner !== false);
  const inReview = list.some((p) => IN_REVIEW.includes(p.status));
  const queueTotal = queueResp?.queue?.total ?? 0;
  const trials = (questsResp?.quests ?? []).filter((q) => q.unlocked && !q.completed);
  const htStats = htResp?.stats ?? null;
  // Without the project list the usual advice would be "start your first project".
  const step = projectsResp
    ? nextStep(list, !creationClosed())
    : { h: "Couldn't load your projects", s: "Open the projects page to try again.", href: "/projects", b: "OPEN" };
  const trial = barTrial(trials, list);
  const linked = trial ? list.find((p) => Number(p.sidequest_id) === Number(trial.id)) : null;
  const need = trial?.min_hours != null ? Number(trial.min_hours) : 0;
  const secs = linked ? linkedSeconds(linked, htStats) : shippedSeconds(list, htStats);
  const hours = secs / 3600;
  const pct = need ? Math.max(0, Math.min(100, (hours / need) * 100)) : 0;

  const level = wallet?.level ?? 0;
  const nextAt = wallet?.reForNextLevel ?? 0;
  const re = wallet?.re ?? 0;
  const maxLevel = wallet?.maxLevel ?? 100;
  const cells = levelBarCells(re, nextAt, wallet?.reForCurrentLevel ?? 0);

  const recent = (notifsResp?.notifications ?? []).slice(0, 5);
  const activeEvents = (eventsResp?.events ?? []).filter((event) => event && String(event.name || "").trim());
  const beaconProjects = Math.max(0, wallet?.beaconProjects ?? 0);
  const beaconLeft = Math.max(0, wallet?.beaconUnlocks ?? 0);
  const beaconUsed = Math.max(0, wallet?.beaconSpent ?? beaconProjects - beaconLeft);
  // A row of pips per Beacon project (capped so a prolific builder's card
  // doesn't turn into a wall of squares). Gold = still unspent.
  const beaconPips = Math.min(beaconProjects, 12);

  return (
    <>
      <h1 className={pageTitle}>OVERVIEW</h1>
      <div className={pageSub}>Where you&apos;re at, and what to do next.</div>

      {activeEvents.length > 0 ? (
        <section
          aria-label="Active Pixl events"
          className="mt-4 flex min-w-0 flex-wrap items-start gap-3 border-2 border-stroke bg-gold px-3 py-2.5 text-[#16161e]"
        >
          <Image src="/img/pixl-ui/pixel_sparkle.png" alt="" aria-hidden width={16} height={16} className="mt-1 size-4 shrink-0 [image-rendering:pixelated]" />
          <div className="flex min-w-0 flex-1 flex-wrap gap-x-3 gap-y-1 text-sm leading-[1.45]">
            {activeEvents.map((event) => {
              let summary = "";
              if (event.type === "community_goal" && Number(event.target) > 0) {
                summary = `${Math.max(0, Math.round(Number(event.progress) || 0))}/${Math.round(Number(event.target))} ships`;
                if (Number.isFinite(Number(event.bonus_pct))) summary += ` · +${Math.max(0, Math.round(Number(event.bonus_pct)))}% RE`;
              } else if (event.type === "bounty" && Number(event.reward) > 0) {
                summary = `+${Math.round(Number(event.reward)).toLocaleString()} PX bounty`;
              }
              return (
                <span key={event.id ?? event.name} className="min-w-0 break-words">
                  <strong className="font-bold">{event.name}</strong>{summary ? ` · ${summary}` : ""}
                </span>
              );
            })}
          </div>
        </section>
      ) : null}

      <div className="mt-[22px] grid grid-cols-[minmax(0,1.65fr)_minmax(260px,.85fr)] items-stretch gap-4 max-[1000px]:grid-cols-1">
        <section className={cn(panel, "border-t-[3px] border-t-gold")} aria-label="Next step and tracked hours">
          <Link
            className="group block min-w-0 px-5 py-4 text-ink no-underline hover:bg-panel-2 focus-visible:outline focus-visible:outline-3 focus-visible:outline-offset-[-3px] focus-visible:outline-accent"
            href={step.href}
          >
            <span className="flex min-w-0 items-start justify-between gap-4">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex items-center gap-2 font-pixel text-[11px] uppercase tracking-[.8px] text-ink">
                  <i aria-hidden className="size-2 shrink-0 border border-stroke bg-gold" />
                  Next up
                </span>
                <span className="mt-1 block break-words font-pixel text-[19px] leading-[1.25] tracking-[.2px] text-ink">{step.h}</span>
                <span className="mt-2 block break-words text-[15px] leading-[1.45] text-dim">{step.s}</span>
                {inReview && queueTotal > 0 ? (
                  <span className="mt-1 block break-words text-[13.5px] leading-[1.45] text-faint">
                    {queueTotal} project{queueTotal === 1 ? "" : "s"} in review right now.
                  </span>
                ) : null}
              </span>
              <span className="inline-flex shrink-0 border-2 border-stroke bg-gold px-4 py-[10px] font-pixel text-xs tracking-[.5px] text-[#16161e] uppercase group-hover:bg-gold-soft">
                {step.b}
              </span>
            </span>
          </Link>

          <div className="mx-5 mb-5 border-t-2 border-stroke pt-4">
            <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
              <div className="min-w-0">
                <div className={hoursBig}>{formatHours(secs)}</div>
                <div className={hoursSub}>{linked ? `tracked on ${linked.name}` : "tracked across shipped projects"}</div>
              </div>
              <div className="min-w-0 text-right">
                <div className="font-pixel text-2xl leading-[1.2] tracking-[.3px] text-ink">
                  {need ? `${need}H GOAL` : "SHIPPED"}
                </div>
                <div className={hoursSub}>
                  {need ? (hours >= need ? "goal reached" : `${Math.ceil(need - hours)}h remaining`) : "tracked hours"}
                </div>
              </div>
            </div>
            <div
              role="progressbar"
              aria-label={need ? "Trial hours progress" : "Tracked project hours"}
              aria-valuemin={0}
              aria-valuemax={need || Math.max(hours, 1)}
              aria-valuenow={need ? Math.min(hours, need) : hours}
              className="mt-3 h-[14px] overflow-hidden border border-stroke bg-panel-deep"
            >
              <div className="h-full bg-gold transition-[width] duration-500" style={{ width: `${need ? pct : 100}%` }} />
            </div>
            <div className="mt-2 flex justify-between gap-2 text-xs tabular-nums text-dim">
              <span>0h</span>
              <span>{need ? `${need}h goal` : `${formatHours(secs)} tracked`}</span>
            </div>
          </div>
        </section>

        <aside className={rack} aria-labelledby="player-status-heading">
          <h2 id="player-status-heading" className="mb-3 border-b border-[var(--rack-stroke)] pb-3 font-pixel text-base tracking-[.6px]">
            PLAYER STATUS
          </h2>
          <div className="grid grid-cols-2 gap-x-3 gap-y-3">
            <div className={cn("min-w-0 border-b pb-3", rackRule)}>
              <div className={cn("flex min-w-0 items-center gap-2", rackLabel)}>
                <Image src="/img/pixel_currency.png" alt="" aria-hidden width={14} height={14} className="size-[14px] shrink-0 [image-rendering:pixelated]" />
                <span>Pixels</span>
              </div>
              <div className={cn(rackValue, "text-gold")}>{wallet ? Math.round(wallet.pixels).toLocaleString("en-US") : "--"}</div>
              <div className={rackSub}>Spendable in the shop</div>
            </div>
            <div className={cn("min-w-0 border-b pb-3", rackRule)}>
              <div className={cn("flex min-w-0 items-center gap-2", rackLabel)}>
                <Image src="/img/pixl-ui/icon_level.png" alt="" aria-hidden width={14} height={14} className="size-[14px] shrink-0 [image-rendering:pixelated]" />
                <span className="break-words">Restoration Energy</span>
              </div>
              <div className={cn(rackValue, "text-teal")}>{wallet ? Math.round(re).toLocaleString("en-US") : "--"}</div>
              <div className={rackSub}>Lifetime, never spent</div>
            </div>
            <div className={cn("col-span-2 min-w-0 border-b pb-3", rackRule)}>
              <div className={cn("flex items-center gap-2", rackLabel)}>
                <Image src="/img/pixl-ui/icon_check.png" alt="" aria-hidden width={14} height={14} className="size-[14px] shrink-0 [image-rendering:pixelated]" />
                <span>Approved hours</span>
              </div>
              <div className={rackValue}>{wallet ? Math.round(wallet.approvedHours).toLocaleString("en-US") : "--"}</div>
              <div className={rackSub}>Signed off by a reviewer</div>
            </div>
          </div>
          <div className="mt-3 border-t-2 border-[var(--rack-stroke)] pt-3">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <span className="font-pixel text-base tracking-[.2px]">LEVEL {wallet ? level : "--"}</span>
              <span className="text-right text-sm tabular-nums text-[var(--rack-sub)]">
                {!wallet ? "couldn't load" : level >= maxLevel ? "max level" : `${Math.max(0, Math.ceil(nextAt - re))} RE to level ${level + 1}`}
              </span>
            </div>
            <div className="mt-3 flex gap-1" role="img" aria-label={`Level ${level} progress`}>
              {cells.map((on, i) => (
                <i key={i} aria-hidden className={cn("h-2.5 min-w-0 flex-1 border", on ? "border-gold bg-gold" : "border-[var(--rack-stroke)] bg-[var(--rack-track)]")} />
              ))}
            </div>
          </div>
        </aside>
      </div>

      <section
        className={cn(panel, "mt-4")}
        aria-labelledby="beacon-heading"
      >
        <div className="flex flex-wrap items-center gap-4 px-5 py-4">
          <Image
            src="/img/pixl-ui/icon_beacon.png"
            alt=""
            aria-hidden
            width={44}
            height={44}
            className="size-11 shrink-0 [image-rendering:pixelated]"
          />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="beacon-heading" className={panelHTitle}>
                BEACON UNLOCKS
              </h2>
              {beaconProjects > 0 ? (
                <span className={badgeVariants({ tone: beaconLeft > 0 ? "gold" : "default" })}>
                  {beaconLeft} LEFT
                </span>
              ) : null}
            </div>
            <p className="mt-1 max-w-[62ch] text-[13.5px] leading-[1.5] text-dim">
              {beaconProjects === 0
                ? "A reviewer can pick a standout project as a Beacon. Each Beacon earns one unlock for Beacon-locked shop rewards."
                : "One Beacon project earns one unlock. Spending it claims one Beacon-locked shop reward, and an item you already own stays unlocked."}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <div className="text-right">
              <div className="font-pixel text-[34px] leading-none tracking-[.4px] text-gold tabular-nums">
                {beaconLeft}
              </div>
              <div className="mt-1 font-pixel text-[10px] uppercase tracking-[.8px] text-faint">
                unspent
              </div>
            </div>
            <Link href="/shop?beacon=1" className={buttonVariants({ variant: "dark", size: "sm" })}>
              SHOP BEACON REWARDS
            </Link>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t-2 border-stroke px-5 py-2.5">
          {beaconPips > 0 ? (
            <div className="flex items-center gap-1" aria-hidden>
              {Array.from({ length: beaconPips }, (_, i) => (
                <i
                  key={i}
                  className={cn(
                    "h-2.5 w-4 border-2 border-stroke",
                    i < beaconLeft ? "bg-gold" : "bg-panel-deep",
                  )}
                />
              ))}
              {beaconProjects > beaconPips ? (
                <span className="ml-1 text-xs tabular-nums text-faint">+{beaconProjects - beaconPips}</span>
              ) : null}
            </div>
          ) : null}
          <span className="text-[12.5px] tabular-nums text-faint">
            {beaconProjects === 0
              ? "No Beacon projects yet"
              : `${beaconProjects} Beacon project${beaconProjects === 1 ? "" : "s"} · ${beaconUsed} used`}
          </span>
          <Link
            href="/docs/shop#h-beacon-unlocks"
            className="ml-auto text-[12.5px] text-ink underline decoration-gold underline-offset-[3px] hover:decoration-accent"
          >
            How Beacons work
          </Link>
        </div>
      </section>

      <div className="mt-4 grid grid-cols-2 items-stretch gap-4 max-[760px]:grid-cols-1">
        <section className={cn(panel, "px-5 py-4")} aria-labelledby="your-projects-heading">
          <div className="mb-3 flex items-center justify-between gap-2 border-b border-[color-mix(in_srgb,var(--stroke)_35%,transparent)] pb-2">
            <h2 id="your-projects-heading" className={panelHTitle}>YOUR PROJECTS</h2>
            <Link href="/projects" className="shrink-0 text-sm text-ink underline decoration-gold underline-offset-[3px] hover:decoration-accent">
              All projects
            </Link>
          </div>
          <div className="flex flex-col">
            {!projectsResp ? (
              <div className={cn(quiet, "py-2")}>Couldn&apos;t load your projects right now.</div>
            ) : list.length === 0 ? (
              <div className={cn(quiet, "py-2")}>Nothing here yet. Your first project starts on the projects page.</div>
            ) : (
              list.slice(0, 5).map((p, i) => (
                  <Link
                    key={p.id ?? i}
                    className="group flex min-w-0 items-center justify-between gap-3 border-b border-[color-mix(in_srgb,var(--stroke)_35%,transparent)] px-1.5 py-2 no-underline first:border-t first:border-[color-mix(in_srgb,var(--stroke)_35%,transparent)] hover:bg-panel-2"
                    href={p.id ? `/projects/${p.id}` : "/projects"}
                  >
                    <span className="min-w-0 flex-1 break-words text-sm text-ink">{p.name || "Untitled"}</span>
                    <span
                      className={cn(
                        "inline-flex shrink-0 items-center gap-1.5 border-2 px-2 py-1 font-pixel text-[10px] tracking-[.4px]",
                        TAG_TONE[p.status],
                      )}
                    >
                      <i aria-hidden className="size-1.5 bg-current" />
                      {STATUS_LABEL[p.status] ?? String(p.status ?? "").toUpperCase()}
                    </span>
                  </Link>
              ))
            )}
          </div>
        </section>
        <section className={cn(panel, "px-5 py-4")} aria-labelledby="recent-heading">
          <div className="mb-3 flex items-center justify-between gap-2 border-b border-[color-mix(in_srgb,var(--stroke)_35%,transparent)] pb-2">
            <h2 id="recent-heading" className={panelHTitle}>RECENT</h2>
          </div>
          <div className="flex flex-col gap-2.5">
            {!notifsResp ? (
              <div className={quiet}>Couldn&apos;t load your notifications right now.</div>
            ) : recent.length === 0 ? (
              <div className={quiet}>Nothing yet. Approvals, invites and orders show up here.</div>
            ) : (
              recent.map((n, i) => (
                <div key={i} className="flex min-w-0 items-start justify-between gap-3 text-sm leading-[1.45] text-dim">
                  <span
                    className={cn(
                      "mt-[5px] inline-block size-1.5 shrink-0 border border-stroke",
                      n.read ? "bg-stroke" : "bg-gold",
                    )}
                  />
                  <span className="min-w-0 flex-1 break-words">{n.body || n.title || ""}</span>
                  <span className="shrink-0 whitespace-nowrap text-xs text-faint">{timeAgo(n.created_at)}</span>
                </div>
              ))
            )}
          </div>
        </section>
      </div>

      <nav aria-label="Dashboard guides" className="mt-4 grid grid-cols-4 border-y border-[color-mix(in_srgb,var(--stroke)_35%,transparent)] max-[760px]:grid-cols-2 max-[420px]:grid-cols-1">
        <Link href="/docs/first-project" className="border-l border-[color-mix(in_srgb,var(--stroke)_35%,transparent)] px-3 py-3 no-underline first:border-l-0 hover:bg-panel-2 max-[420px]:border-l-0 max-[420px]:border-t max-[420px]:first:border-t-0">
          <span className="block font-pixel text-[11px] tracking-[.4px] text-ink">FIRST PROJECT</span>
          <span className="mt-1 block text-sm leading-[1.45] text-dim">The whole loop, start to finish</span>
        </Link>
        <Link href="/docs/shipping" className="border-l border-[color-mix(in_srgb,var(--stroke)_35%,transparent)] px-3 py-3 no-underline hover:bg-panel-2 max-[420px]:border-l-0 max-[420px]:border-t">
          <span className="block font-pixel text-[11px] tracking-[.4px] text-ink">SHIP RULES</span>
          <span className="mt-1 block text-sm leading-[1.45] text-dim">What the submit button checks</span>
        </Link>
        <Link href="/docs/energy" className="border-l border-[color-mix(in_srgb,var(--stroke)_35%,transparent)] px-3 py-3 no-underline hover:bg-panel-2 max-[420px]:border-l-0 max-[420px]:border-t">
          <span className="block font-pixel text-[11px] tracking-[.4px] text-ink">RE &amp; LEVELS</span>
          <span className="mt-1 block text-sm leading-[1.45] text-dim">How your rate actually works</span>
        </Link>
        <Link href="/explore" className="border-l border-[color-mix(in_srgb,var(--stroke)_35%,transparent)] px-3 py-3 no-underline hover:bg-panel-2 max-[420px]:border-l-0 max-[420px]:border-t">
          <span className="block font-pixel text-[11px] tracking-[.4px] text-ink">EXPLORE</span>
          <span className="mt-1 block text-sm leading-[1.45] text-dim">See what others shipped</span>
        </Link>
      </nav>

      <a
        href={phantomUrl("dashboard_page")}
        target="_blank"
        rel="noopener noreferrer"
        className="mt-4 flex flex-wrap items-center gap-4 border-2 border-stroke bg-[#0b0b0c] px-5 max-[520px]:[&>span:nth-of-type(2)]:w-full max-[520px]:[&>span:nth-of-type(2)]:justify-center py-4 text-[#efeee9] no-underline shadow-drop transition-colors hover:bg-[#17171a] focus-visible:outline focus-visible:outline-3 focus-visible:outline-offset-[-3px] focus-visible:outline-accent"
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/phantom/hack-club-flag.png"
          alt=""
          aria-hidden="true"
          className="phantom-flag w-[52px] shrink-0 brightness-[1.6] contrast-[1.05] grayscale opacity-85"
        />
        <span className="min-w-0 flex-1">
          <span className="phantom-wordmark-solid block text-[24px] leading-[.85]">PHANTOM</span>
          <span className="mt-1 block text-[13.5px] leading-[1.4] text-[#efeee9]/70">
            Hack Club&apos;s escape-room YSWS &mdash; IRL in Philadelphia + online &middot; {PHANTOM_DATES}
          </span>
        </span>
        <span className="inline-flex shrink-0 border-2 border-[#efeee9] bg-[#efeee9] px-4 py-2 font-pixel text-xs uppercase tracking-[.5px] text-[#0b0b0c]">
          Enter the void <span aria-hidden="true" className="ml-1">&#8599;</span>
        </span>
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
    </>
  );
}

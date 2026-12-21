/* eslint-disable @next/next/no-img-element */
import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";
import "./_ui/admin.css";
import "./_ui/themes.css";
import "./_ui/fonts.css";
import "./_ui/motion.css";
import { fontVariables } from "./fonts";
import { getAccess } from "@/lib/guard";
import { getSession } from "@/lib/session";
import { countReviewTabs, countOpenReports, countPendingOrders, getStaffSettings } from "@/lib/db";
import { countOpenTickets } from "@/lib/tickets";
import { ReviewCelebration } from "@/app/_components/ReviewCelebration";
import TopNav from "@/app/_ui/TopNav";
import type { NavModel } from "@/app/_ui/nav";
import CommandPalette from "@/app/_ui/CommandPalette";
import Tooltips from "@/app/_ui/Tooltips";
import RouteProgress from "@/app/_ui/RouteProgress";
import StaleDeployGuard from "@/app/_ui/StaleDeployGuard";
import { buildNav } from "@/app/_ui/nav";
import { Button, Icon, Mono } from "@/app/_ui/ui";

export const metadata: Metadata = {
  title: { default: "Pixl · Staff dashboard", template: "%s · Pixl" },
  description: "The Pixl team's home for reviews, players, and pixels",
  // Internal tool: keep it out of search entirely. Deliberately not paired
  // with a robots.txt disallow, which would stop crawlers from ever seeing
  // this noindex and dropping an already-indexed URL.
  robots: { index: false, follow: false },
};

export const viewport = {
  width: "device-width",
  initialScale: 1,
};

// Badge counts in the top bar. Each is best effort: a slow or failing count
// must never take the whole dashboard down with it. A short in-process cache
// keeps them from re-running on every single navigation; badges being a few
// seconds stale is fine, and it saves up to four queries per page load.
const NAV_COUNTS_TTL_MS = 10_000;
const navCountsCache = new Map<string, { at: number; value: Record<string, number> }>();
const navCountsCacheOn = () => process.env.NODE_ENV === "production";

async function navCounts(access: NonNullable<Awaited<ReturnType<typeof getAccess>>>) {
  const owner = access.isOwner;
  const key = `${owner ? 1 : 0}${access.isReviewer ? 1 : 0}${access.isHelper ? 1 : 0}${access.isFulfiller ? 1 : 0}`;
  const hit = navCountsCacheOn() ? navCountsCache.get(key) : undefined;
  if (hit && Date.now() - hit.at < NAV_COUNTS_TTL_MS) return hit.value;

  const safe = async (fn: () => Promise<number>) => {
    try {
      return await fn();
    } catch (e) {
      console.error("[layout] nav count failed", (e as Error).message);
      return 0;
    }
  };
  const [review, reports, tickets, orders] = await Promise.all([
    owner || access.isReviewer ? safe(async () => (await countReviewTabs()).pending) : 0,
    owner ? safe(countOpenReports) : 0,
    access.isHelper ? safe(countOpenTickets) : 0,
    access.isFulfiller ? safe(countPendingOrders) : 0,
  ]);
  const value = { "/review": review, "/reports": reports, "/tickets": tickets, "/fulfillment": orders };
  if (navCountsCacheOn()) navCountsCache.set(key, { at: Date.now(), value });
  return value;
}

// Streams badges
async function TopNavWithCounts({
  nav,
  access,
}: {
  nav: NavModel;
  access: NonNullable<Awaited<ReturnType<typeof getAccess>>>;
}) {
  return <TopNav nav={nav} counts={await navCounts(access)} />;
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Parallel with access
  const slackId = (await getSession())?.slackId;
  const settingsPromise = slackId ? getStaffSettings(slackId) : null;
  const access = await getAccess();

  if (!access) {
    return (
      <html lang="en" className={fontVariables}>
        <body>
          <Suspense>
            <RouteProgress />
          </Suspense>
          <StaleDeployGuard />
          <div className="admin-shell">{children}</div>
        </body>
      </html>
    );
  }

  const session = access.session;
  const nav = buildNav(access);
  const settings = await (settingsPromise ?? getStaffSettings(session.slackId));
  const firstName = session.name.split(" ")[0] || "Staff";

  return (
    <html
      lang="en"
      className={fontVariables}
      data-theme={settings.theme}
      data-accent={settings.accent}
      data-font={settings.font}
      data-mono-font={settings.monoFont}
      data-density={settings.compact ? "compact" : "normal"}
    >
      <body>
        <div className="admin-shell">
          <Suspense>
            <RouteProgress />
          </Suspense>
          <StaleDeployGuard />
          <ReviewCelebration confetti={settings.confetti} sound={settings.sound} />
          <Tooltips />
          <header className="hc-topbar sticky top-0 z-20">
            <div className="hc-topbar-inner mx-auto flex min-h-14 max-w-[1840px] flex-wrap items-center gap-x-6 gap-y-2 px-6 py-2">
              <Link href="/" className="flex shrink-0 items-center gap-2">
                <img src="/logo.png" alt="Pixl" width={28} height={28} />
                <span className="hc-heading">Pixl</span>
              </Link>
              <Suspense fallback={<TopNav nav={nav} counts={{}} />}>
                <TopNavWithCounts nav={nav} access={access} />
              </Suspense>
              <div className="flex min-w-48 flex-1 justify-center">
                <CommandPalette nav={nav} />
              </div>
              <div className="flex shrink-0 items-center gap-3">
                <span className="hidden text-sm 2xl:inline">
                  <span className="font-bold">{firstName}</span>{" "}
                  <span className="hc-muted">
                    (<Mono>{session.slackId}</Mono>)
                  </span>
                </span>
                <Link
                  href="/settings"
                  className="hc-btn hc-btn-ghost hc-btn-sm hc-btn-icon"
                  title="Settings"
                  aria-label="Settings"
                >
                  <Icon glyph="settings" size={20} />
                </Link>
                <form action="/api/auth/logout" method="post">
                  <Button type="submit" variant="ghost" size="sm" icon="door-leave">
                    Log out
                  </Button>
                </form>
              </div>
            </div>
          </header>
          <main className="hc-main mx-auto max-w-[1840px] px-6 py-8">{children}</main>
        </div>
      </body>
    </html>
  );
}

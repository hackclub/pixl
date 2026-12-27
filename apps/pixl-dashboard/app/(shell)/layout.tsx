import { headers } from "next/headers";
import { Suspense } from "react";
import { RouteProgress } from "@/components/route-progress";
import { MAIN_ID, SkipLink } from "@/components/skip-link";
import { wrap } from "@/components/ui/primitives";
import { cn } from "@/lib/cn";
import { serverApi, serverGet } from "@/lib/server-api";
import { getSession } from "@/lib/session";
import { sessionRejected } from "@/lib/session-expiry";
import { GAME_URL } from "@/lib/urls";
import { config, formatDate, shopClosingDate, submissionDeadline } from "@/app/_generated/config";
import { DeadlineBanner } from "./deadline-banner";
import { Gate } from "./gate";
import { NpsReminder } from "./nps-reminder";
import { PromoBanner } from "./promo-banner";
import { ShellNav } from "./shell-nav";

interface Wallet {
  pixels: number;
  re: number;
}
interface EventsActive {
  community_re: number;
}

export default async function ShellLayout({ children }: { children: React.ReactNode }) {
  // Verified locally against JWT_SECRET on every request.
  const session = await getSession();

  // proxy.ts forwards the requested path so the no-JS login link returns to
  // the same page; safeNext() re-checks it server side.
  const here = async () => (await headers()).get("x-pixl-path") ?? "/dashboard";

  if (!session) return <Gate next={await here()} />;

  const [walletRes, events, nps] = await Promise.all([
    serverGet<Wallet>("/api/profile/wallet"),
    serverApi<EventsActive>("/api/events/active"),
    serverApi<{ available?: boolean; answered?: boolean; wave?: string }>("/api/nps/status"),
  ]);
  const npsWave = nps?.available && !nps.answered ? nps.wave : undefined;
  // The JWT still verifies locally but apps/server has revoked it (or banned
  // the player): treat it as signed out. Render the Gate right here instead of
  // bouncing through /api/auth/expired, which the emergency nginx block in front
  // of the site answers with a hard 429. Logging in again overwrites the stale
  // cookie, so there is nothing to clear first.
  if (!walletRes.ok && sessionRejected(walletRes.status, walletRes.error)) return <Gate next={await here()} />;
  const wallet = walletRes.ok ? walletRes.data : null;

  return (
    <>
      <Suspense>
        <RouteProgress />
      </Suspense>
      <SkipLink />
      <ShellNav
        game={GAME_URL}
        displayName={session.displayName}
        pixels={wallet ? Math.round(wallet.pixels) : null}
        re={wallet ? Math.round(wallet.re) : null}
        communityRe={events ? Math.round(events.community_re) : null}
        npsPending={!!npsWave}
      />
      {/* Clears the fixed sidebar and top rail (a bottom dock under 900px). */}
      <div className="pt-[54px] pl-(--sidebar) max-[900px]:pb-[64px] max-[900px]:pl-0">
        <aside aria-label="Announcements" className="px-[20px]">
          {npsWave ? <NpsReminder wave={npsWave} /> : null}
          <DeadlineBanner
            deadline={config.submissionDeadline}
            label={formatDate(submissionDeadline)}
            shopCloses={config.shopClosingDate}
            shopLabel={`${formatDate(shopClosingDate)} at 15:00 UTC`}
            serverNow={new Date().toISOString()}
          />
          <PromoBanner />
        </aside>
        <main id={MAIN_ID} tabIndex={-1} className={cn(wrap, "outline-none")}>
          {children}
        </main>
      </div>
    </>
  );
}

"use client";

// Shared body for the app's error boundaries: app/error.tsx (the whole page)
// and app/(shell)/error.tsx (inside the signed-in frame, nav still usable).
import { useEffect } from "react";
import { Button, panel } from "@/components/ui/primitives";
import { cn } from "@/lib/cn";
import { isStaleDeploy } from "@/lib/stale-deploy";

const RELOAD_FLAG = "pixl:stale-deploy-reload";

export interface ErrorPageProps {
  error: Error & { digest?: string };
  /** Re-fetches and re-renders the failed segment (reset() would not re-fetch). */
  retry: () => void;
}

export function ErrorPanel({ error, retry }: ErrorPageProps) {
  const staleDeploy = isStaleDeploy(error.message);

  // A tab may submit a Server Action from the build that was active before a
  // deployment. Reload once to fetch the matching action IDs and assets.
  useEffect(() => {
    if (!staleDeploy) {
      console.error(error);
      return;
    }

    const key = `${RELOAD_FLAG}:${location.pathname}`;
    try {
      const lastReload = Number(sessionStorage.getItem(key));
      if (Number.isFinite(lastReload) && Date.now() - lastReload < 10_000) return;
      sessionStorage.setItem(key, String(Date.now()));
    } catch {
      // Storage may be blocked; still make one best-effort reload.
    }
    window.location.reload();
  }, [error, staleDeploy]);

  return (
    <section role="alert" className={cn(panel, "mx-auto max-w-[560px] px-6 py-10 text-center")}>
      <h1 className="font-pixel text-[26px] leading-tight text-ink">
        {staleDeploy ? "PIXL WAS UPDATED" : "SOMETHING WENT WRONG"}
      </h1>
      <p className="mt-3 text-dim">
        {staleDeploy
          ? "This tab had an old version open. Refresh the page, then repeat your last action."
          : "This page couldn't load. Try again, and if it keeps failing, come back in a few minutes."}
      </p>
      {error.digest ? <p className="mt-2 font-mono text-[12px] text-faint">Error code: {error.digest}</p> : null}
      <Button className="mt-6" onClick={() => (staleDeploy ? window.location.reload() : retry())}>
        {staleDeploy ? "REFRESH" : "TRY AGAIN"}
      </Button>
    </section>
  );
}

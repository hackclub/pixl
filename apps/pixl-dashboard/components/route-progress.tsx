"use client";

// A thin bar along the top of the window from the moment an in-app link is
// clicked until the new page has rendered, so every navigation gives instant
// feedback even while the server is still working. New-tab clicks, downloads,
// hash links and links to other sites are left alone. Same behaviour as the
// internal dashboard's app/_ui/RouteProgress.tsx.
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";

// A thin bar along the top of the window from the moment an in-app link is
// clicked until the new page has rendered, so every navigation gives instant
// feedback even while the server is still working. New-tab clicks, downloads,
// hash links, links to other sites and links marked data-no-progress (the
// fulfillment rows, which show their own indicator) are left alone.

type Phase = "idle" | "loading" | "done";

const SAFETY_MS = 12_000;

function isInternalNav(e: MouseEvent): boolean {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return false;
  const a = (e.target as Element | null)?.closest?.("a");
  if (!a || !a.href || a.hasAttribute("download")) return false;
  if (a.target && a.target !== "_self") return false;
  let url: URL;
  try {
    url = new URL(a.href, window.location.href);
  } catch {
    return false;
  }
  if (url.origin !== window.location.origin) return false;
  // Same page (or only the hash changes): no navigation to wait for.
  return url.pathname !== window.location.pathname || url.search !== window.location.search;
}

export function RouteProgress() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const [phase, setPhase] = useState<Phase>("idle");
  const timers = useRef<number[]>([]);

  const clear = () => {
    timers.current.forEach((t) => window.clearTimeout(t));
    timers.current = [];
  };

  const finish = () => {
    clear();
    setPhase((p) => (p === "loading" ? "done" : p));
    timers.current.push(window.setTimeout(() => setPhase("idle"), 420));
  };

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (!isInternalNav(e)) return;
      clear();
      setPhase("loading");
      // Never leave the bar stuck if a navigation is cancelled or fails.
      timers.current.push(window.setTimeout(finish, SAFETY_MS));
    };
    // Capture phase: next/link calls preventDefault on every client-side
    // navigation, so by the bubble phase a normal Link click looks cancelled.
    document.addEventListener("click", onClick, true);
    return () => {
      document.removeEventListener("click", onClick, true);
      clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The URL changed: the new page has committed.
  useEffect(() => {
    finish();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname, search]);

  return <div className="mo-progress" data-phase={phase} aria-hidden />;
}

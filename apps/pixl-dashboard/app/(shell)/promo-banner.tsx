"use client";

import { useEffect, useRef, useState } from "react";
import { useReducedMotion } from "@/components/use-reduced-motion";
import { cn } from "@/lib/cn";
import { PHANTOM_DATES } from "@/lib/phantom";
import { PROMOS, PROMO_ROTATE_MS, nextPromoIndex, promoUrl, type Promo, type PromoId } from "@/lib/promos";

// Cross-promos for the Hack Club events that come after Pixl (Phantom and
// Crossroads, with Fellows to follow). It lives in the shell so every signed-in page
// gets it, but it is one slim strip and remembers a dismissal, so it never
// becomes furniture. With more than one event in lib/promos.ts it shows the
// next one every 10 seconds, holding still while the pointer or keyboard
// focus is on it and for visitors who asked for less motion.
// app/layout.tsx reads the same key before first paint and marks <html
// data-promo="off">, which hides the strip (globals.css) with no flash.
const DISMISS_KEY = "pixl_promo_banner_dismissed_v1";
const MEDIUM = "dashboard_banner";

// One look per event. Each view fills the whole strip, background included;
// the frame, the switcher and the dismiss button are shared.
type PromoViewProps = { promo: Promo; reduceMotion: boolean };
const PROMO_VIEWS: Record<PromoId, (props: PromoViewProps) => React.JSX.Element> = {
  crossroads: CrossroadsView,
  phantom: PhantomView,
};

export function PromoBanner() {
  const [dismissed, setDismissed] = useState(false);
  const [index, setIndex] = useState(0);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  // The first event is there from the start; only a swap fades in.
  const [swapped, setSwapped] = useState(false);
  const reduceMotion = useReducedMotion();
  const count = PROMOS.length;

  useEffect(() => {
    try {
      if (window.localStorage.getItem(DISMISS_KEY) === "1") setDismissed(true);
    } catch {
      // Private mode / blocked storage: keep the banner instead of crashing.
    }
  }, []);

  const rotating = count > 1 && !dismissed && !reduceMotion && !hovered && !focused;
  useEffect(() => {
    if (!rotating) return;
    const timer = window.setInterval(() => {
      setSwapped(true);
      setIndex((i) => nextPromoIndex(i, count));
    }, PROMO_ROTATE_MS);
    return () => window.clearInterval(timer);
  }, [rotating, count]);

  function dismiss() {
    setDismissed(true);
    document.documentElement.dataset.promo = "off";
    try {
      window.localStorage.setItem(DISMISS_KEY, "1");
    } catch {
      // The banner still closes for this page view.
    }
  }

  const promo = PROMOS[index % Math.max(count, 1)];
  if (dismissed || !promo) return null;
  const View = PROMO_VIEWS[promo.id];

  return (
    <section
      data-promo-banner
      aria-label={`${promo.name}, a Hack Club event`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false);
      }}
      className="relative mx-auto mt-3 max-w-[1120px] overflow-hidden border-2 border-stroke bg-[#0b0b0c] text-[#efeee9] shadow-[4px_4px_0_var(--stroke)]"
    >
      <div key={promo.id} className={cn(swapped && "mo-swap")}>
        <View promo={promo} reduceMotion={reduceMotion} />
      </div>

      {count > 1 ? (
        <div className="absolute right-1 bottom-1 z-20 flex" role="group" aria-label="Choose an event">
          {PROMOS.map((p, i) => (
            <button
              key={p.id}
              type="button"
              onClick={() => {
                setSwapped(true);
                setIndex(i);
              }}
              aria-label={`Show ${p.name}`}
              aria-current={i === index ? "true" : undefined}
              className="group flex size-6 items-center justify-center focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#efeee9]"
            >
              <span
                className={cn(
                  "size-2.5 border border-[#efeee9]/60 transition-colors",
                  i === index ? "bg-[#efeee9]" : "group-hover:bg-[#efeee9]/40",
                )}
              />
            </button>
          ))}
        </div>
      ) : null}

      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss this banner"
        title="Dismiss"
        className="absolute top-2 right-2 z-20 flex size-7 items-center justify-center border border-[#efeee9]/25 font-mono text-[16px] leading-none text-[#efeee9]/55 transition-colors hover:border-[#efeee9]/60 hover:text-[#efeee9] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#efeee9]"
      >
        &times;
      </button>
    </section>
  );
}

// Crossroads: Hack Club's hackathon on trains across Europe, February 2027.
// The crossing sign and wordmark are Crossroads' own (hackclub/crossroads,
// platform/src/lib/assets/crossing-hc.webp and rsvp/assets/wordmark.png),
// self-hosted under public/crossroads for the CSP. The copy is from
// crossroads.hackclub.com.
const CROSSROADS_YELLOW = "#f3c233";

// Both lockups keep one height, so the strip doesn't jump as it rotates.
const LOCKUP = "flex min-h-[52px] min-w-0 shrink-0 items-center gap-3 sm:min-h-[64px]";

function CrossroadsView({ promo }: PromoViewProps) {
  return (
    <div className="relative bg-[linear-gradient(100deg,#000_0%,#131828_55%,#272e45_100%)]">
      <div className="relative z-10 flex flex-col gap-3 p-4 pr-11 sm:px-5 sm:py-6 sm:pr-12 min-[1200px]:flex-row min-[1200px]:items-center min-[1200px]:gap-5">
        <div className={LOCKUP}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/crossroads/crossing-sign.webp"
            alt=""
            aria-hidden="true"
            width={256}
            height={256}
            className="size-[52px] shrink-0 sm:size-[64px]"
          />
          {/* The wordmark is black on transparent, so it is inverted for the dark strip. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/crossroads/wordmark.png"
            alt="Crossroads"
            width={500}
            height={100}
            className="h-[32px] w-auto invert sm:h-[42px]"
          />
        </div>

        <div className="min-w-0 flex-1 min-[1200px]:border-l min-[1200px]:border-[#efeee9]/20 min-[1200px]:pl-5">
          <p className="text-[15px] font-semibold leading-[1.25] sm:text-[17px]">
            Pixl ended. Next up: Crossroads. Hack across Europe.
          </p>
          <p className="mt-1 font-mono text-[10px] uppercase leading-[1.45] tracking-[.11em] text-[#efeee9]/70">
            5 days &middot; 6 cities &middot; 30 teenagers &middot; by train &middot; February 2027
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2 min-[1200px]:pl-1">
          <a
            href={promoUrl(promo, MEDIUM)}
            target="_blank"
            rel="noopener noreferrer"
            style={{ ["--cr-yellow" as string]: CROSSROADS_YELLOW }}
            className="group inline-flex items-center gap-2 border-2 border-(--cr-yellow) bg-(--cr-yellow) px-4 py-[9px] font-mono text-[10.5px] font-semibold uppercase tracking-[.14em] text-black transition-colors hover:bg-transparent hover:text-(--cr-yellow) focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--cr-yellow)"
          >
            Get started
            <span
              aria-hidden="true"
              className="text-[13px] transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5"
            >
              &#8599;
            </span>
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        </div>
      </div>
    </div>
  );
}

// Phantom: Hack Club's escape-room YSWS in Philadelphia + online. This is the
// banner that had the slot to itself before, unchanged apart from sharing it.
function PhantomView({ promo, reduceMotion }: PromoViewProps) {
  const videoRef = useRef<HTMLVideoElement>(null);

  // Only decode the loop while the strip is actually on screen, and never
  // autoplay it for visitors who asked for less motion (the poster stays).
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (reduceMotion) {
      video.pause();
      return;
    }

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) void video.play().catch(() => {});
        else video.pause();
      },
      { threshold: 0.2 },
    );
    observer.observe(video);
    return () => observer.disconnect();
  }, [reduceMotion]);

  return (
    <div className="relative">
      <video
        ref={videoRef}
        className="pointer-events-none absolute inset-0 h-full w-full object-cover brightness-[1.8] contrast-[1.12]"
        poster="/phantom/background-poster.jpg"
        muted
        loop
        playsInline
        preload="none"
        disablePictureInPicture
        disableRemotePlayback
        aria-hidden="true"
        tabIndex={-1}
      >
        <source src="/phantom/background.mp4" type="video/mp4" />
      </video>

      {/* Keeps the copy readable over the grain while letting the texture show. */}
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-[linear-gradient(90deg,rgba(11,11,12,.82)_0%,rgba(11,11,12,.56)_42%,rgba(11,11,12,.16)_76%,rgba(11,11,12,.3)_100%)]"
      />
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-[radial-gradient(circle_at_50%_130%,rgba(255,255,255,.07),transparent_58%)]"
      />

      <div className="relative z-10 flex flex-col gap-3 p-4 pr-11 sm:px-5 sm:py-6 sm:pr-12 min-[1200px]:flex-row min-[1200px]:items-center min-[1200px]:gap-5">
        <div className={LOCKUP}>
          {/* The flag is part of Phantom's lockup, desaturated to match it. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/phantom/hack-club-flag.png"
            alt=""
            aria-hidden="true"
            className="phantom-flag w-[76px] shrink-0 brightness-[1.6] contrast-[1.05] grayscale opacity-85 sm:w-[96px]"
          />
          <p className="phantom-wordmark text-[40px] leading-[.8] sm:text-[52px]">PHANTOM</p>
        </div>

        <div className="min-w-0 flex-1 [text-shadow:0_1px_3px_rgba(0,0,0,.6)] min-[1200px]:border-l min-[1200px]:border-[#efeee9]/20 min-[1200px]:pl-5">
          <p className="text-[15px] font-semibold leading-[1.25] sm:text-[17px]">
            Pixl ended. Next up: Phantom, an escape-room YSWS.
          </p>
          <p className="mt-1 font-mono text-[10px] uppercase leading-[1.45] tracking-[.11em] text-[#efeee9]/70">
            IRL in Philadelphia + online &middot; {PHANTOM_DATES} &middot; earn your invite
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2 min-[1200px]:pl-1">
          <a
            href={promoUrl(promo, MEDIUM)}
            target="_blank"
            rel="noopener noreferrer"
            className="group inline-flex items-center gap-2 border-2 border-[#efeee9] bg-[#efeee9] px-4 py-[9px] font-mono text-[10.5px] font-semibold uppercase tracking-[.14em] text-[#0b0b0c] transition-colors hover:bg-transparent hover:text-[#efeee9] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#efeee9]"
          >
            Enter the void
            <span
              aria-hidden="true"
              className="text-[13px] transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5"
            >
              &#8599;
            </span>
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        </div>
      </div>
    </div>
  );
}

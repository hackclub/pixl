"use client";

import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useCallback, useEffect, useRef, useState } from "react";
import { PHANTOM_DATES, phantomUrl } from "@/lib/phantom";

// One-time, dismissible cross-promo for Phantom. It lives in the root layout
// so it can appear over any page the first time someone visits; the localStorage
// flag means it never interrupts them again after they click it away.
const SEEN_KEY = "pixl_phantom_popup_seen_v1";

const details = [
  { label: "When", value: PHANTOM_DATES },
  { label: "Where", value: "Philadelphia + online" },
  { label: "Format", value: "Escape-room YSWS" },
];

export function PhantomPopup() {
  const [open, setOpen] = useState(false);
  const reduceMotion = useReducedMotion() ?? false;
  const cardRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const previousFocus = useRef<Element | null>(null);

  useEffect(() => {
    let seen = false;
    try {
      seen = window.localStorage.getItem(SEEN_KEY) === "1";
    } catch {
      // Private mode / blocked storage: show it, but never crash the page.
    }
    if (seen) return;
    const timer = window.setTimeout(() => setOpen(true), 450);
    return () => window.clearTimeout(timer);
  }, []);

  const dismiss = useCallback(() => {
    setOpen(false);
    try {
      window.localStorage.setItem(SEEN_KEY, "1");
    } catch {
      // Without storage it may show again next visit; still close it now.
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    previousFocus.current = document.activeElement;
    const previousBodyOverflow = document.body.style.overflow;
    const previousHtmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = "hidden";
    document.documentElement.style.overflow = "hidden";
    const focusTimer = window.requestAnimationFrame(() => closeRef.current?.focus());

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        dismiss();
        return;
      }
      if (event.key !== "Tab" || !cardRef.current) return;
      const nodes = cardRef.current.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (nodes.length === 0) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.cancelAnimationFrame(focusTimer);
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousBodyOverflow;
      document.documentElement.style.overflow = previousHtmlOverflow;
      if (previousFocus.current instanceof HTMLElement && previousFocus.current.isConnected) {
        previousFocus.current.focus();
      }
    };
  }, [open, dismiss]);

  return (
    <AnimatePresence>
      {open ? (
        <motion.div
          data-lenis-prevent
          className="fixed inset-0 z-[10000] flex items-start justify-center overflow-y-auto overscroll-contain bg-[#050506]/80 p-4 backdrop-blur-[3px]"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.22 }}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) dismiss();
          }}
        >
          <motion.div
            ref={cardRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="phantom-popup-title"
            className="relative my-auto w-full max-w-[560px] overflow-hidden border-4 border-[#efeee9] bg-[#0b0b0c] text-[#efeee9] shadow-[10px_10px_0_#000]"
            initial={reduceMotion ? false : { opacity: 0, y: 20, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 10, scale: 0.98 }}
            transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
          >
            {/* The same grain as the other Phantom promos, kept static so the
                popup costs one small image and no video decode. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/phantom/background-poster.jpg"
              alt=""
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 h-full w-full object-cover brightness-[1.7] contrast-[1.1]"
            />
            <div
              aria-hidden="true"
              className="absolute inset-0 bg-[linear-gradient(180deg,rgba(11,11,12,.84)_0%,rgba(11,11,12,.92)_56%,rgba(11,11,12,.98)_100%)]"
            />
            <div
              aria-hidden="true"
              className="absolute inset-0 bg-[radial-gradient(circle_at_50%_-10%,rgba(255,255,255,.13),transparent_55%)]"
            />

            <button
              ref={closeRef}
              type="button"
              onClick={dismiss}
              aria-label="Dismiss Phantom popup"
              title="Dismiss"
              className="absolute top-3 right-3 z-20 flex size-9 items-center justify-center border border-[#efeee9]/25 font-mono text-[20px] leading-none text-[#efeee9]/60 transition-colors hover:border-[#efeee9]/60 hover:text-[#efeee9] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#efeee9]"
            >
              &times;
            </button>

            <div className="relative z-10 flex flex-col p-6 sm:p-8">
              <div className="flex items-center gap-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src="/phantom/hack-club-flag.png"
                  alt=""
                  aria-hidden="true"
                  className="phantom-flag w-[64px] shrink-0 brightness-[1.6] contrast-[1.05] grayscale opacity-85"
                />
                <span className="font-mono text-[10px] uppercase leading-[1.4] tracking-[.18em] text-[#efeee9]/55">
                  Hack Club presents
                </span>
              </div>

              <p
                id="phantom-popup-title"
                className="phantom-wordmark-solid mt-3 text-[64px] leading-[.78] sm:text-[76px]"
              >
                PHANTOM
              </p>
              <p className="mt-3 max-w-[30rem] font-pixel text-[20px] leading-[1.15] text-[#efeee9] sm:text-[24px]">
                Pixl ended. Phantom is next.
              </p>
              <p className="mt-2 max-w-[34rem] font-sans text-[13.5px] leading-[1.55] text-[#efeee9]/65">
                An escape-room YSWS — IRL in Philadelphia or online. Build for fifty hours, then find your way out.
              </p>

              <div className="mt-5 grid grid-cols-1 gap-3 border-y border-[#efeee9]/15 py-4 sm:grid-cols-3 sm:gap-2">
                {details.map(({ label, value }) => (
                  <div key={label} className="min-w-0">
                    <div className="font-mono text-[9px] uppercase tracking-[.16em] text-[#efeee9]/45">
                      {label}
                    </div>
                    <div className="mt-1 font-pixel text-[12px] leading-[1.25] text-[#efeee9] sm:text-[13px]">
                      {value}
                    </div>
                  </div>
                ))}
              </div>

              <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:items-center">
                <a
                  href={phantomUrl("site_popup")}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={dismiss}
                  className="group inline-flex items-center justify-center gap-2 border-2 border-[#efeee9] bg-[#efeee9] px-5 py-[10px] font-mono text-[11px] font-semibold uppercase tracking-[.14em] text-[#0b0b0c] transition-colors hover:bg-transparent hover:text-[#efeee9] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#efeee9]"
                >
                  Join Phantom
                  <span
                    aria-hidden="true"
                    className="text-[14px] transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5"
                  >
                    &#8599;
                  </span>
                  <span className="sr-only"> (opens in a new tab)</span>
                </a>
                <button
                  type="button"
                  onClick={dismiss}
                  className="inline-flex items-center justify-center px-2 py-[10px] font-mono text-[10px] uppercase tracking-[.14em] text-[#efeee9]/50 transition-colors hover:text-[#efeee9] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#efeee9]"
                >
                  Maybe later
                </button>
              </div>

              <p className="mt-3 font-sans text-[10.5px] leading-[1.4] text-[#efeee9]/40">
                Phantom is a separate Hack Club event. It opens in a new tab.
              </p>
            </div>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

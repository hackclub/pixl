"use client";
import { useLayoutEffect, useRef } from "react";
import { motion } from "framer-motion";
import { useLocale } from "./LocaleProvider";
import { Crew } from "./Crew";
import { Stat } from "./StatsBand";
import { useEnded } from "./EndedProvider";
import { config } from "@/app/_generated/config";
import { cn } from "@/lib/cn";
import { phantomUrl } from "@/lib/phantom";

// The game lives on its own host; open it in a new tab, never proxied.
const PLAY_URL = config.urls.play;
const DASH_URL = "/dashboard";

export function Hero() {
  const { dict } = useLocale();
  const { ended } = useEnded();
  const t = dict.hero;
  const e = dict.ended;
  const p = dict.phantom;
  const videoRef = useRef<HTMLVideoElement>(null);

  useLayoutEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.defaultMuted = true;
    video.muted = true;

    function tryPlay() {
      video?.play().catch(() => {});
    }

    tryPlay();
    video.addEventListener("canplay", tryPlay);

    const events = ["pointerdown", "touchstart", "keydown", "scroll"];
    function onInteract() {
      tryPlay();
      if (video && !video.paused) {
        events.forEach((e) => window.removeEventListener(e, onInteract));
      }
    }
    events.forEach((e) =>
      window.addEventListener(e, onInteract, { passive: true }),
    );

    return () => {
      video.removeEventListener("canplay", tryPlay);
      events.forEach((e) => window.removeEventListener(e, onInteract));
    };
  }, []);

  return (
    <div className="relative min-h-screen">
      <video
        ref={videoRef}
        className="absolute inset-0 w-full h-full object-cover pointer-events-none"
        autoPlay
        muted
        loop
        playsInline
        disablePictureInPicture
        disableRemotePlayback
        preload="auto"
        poster="/hero-bg-poster.webp"
      >
        <source
          src="/hero-bg.mp4"
          type="video/mp4"
        />
      </video>
      <motion.div
        className="absolute inset-0 bg-black"
        initial={{ opacity: 0.6 }}
        animate={{ opacity: 0 }}
        transition={{ duration: 1.2, ease: "easeOut" }}
      />
      <div className="relative z-10 flex min-h-screen w-full items-center justify-center flex-col py-6">
        <div className="flex flex-col items-center px-4">
          <motion.div
            className={cn(
              "bg-[#fffaf7] border-2 border-black px-4 py-2 sm:px-5 sm:py-3 mb-3 sm:mb-4 mx-4",
              ended ? "max-w-[19rem] sm:max-w-md" : "max-w-[15rem] sm:max-w-sm",
            )}
            style={{ boxShadow: "4px 4px 0px #000", rotate: "-1.5deg" }}
            initial={{ opacity: 0, y: -20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{
              duration: 0.8,
              ease: [0.22, 1, 0.36, 1],
              delay: 0.45,
            }}
          >
            <p className="font-sans font-bold text-xs sm:text-sm leading-snug text-center text-black">
              {ended ? (
                <>
                  <span className="text-[#ec3750]">{e.heroTitle}</span> {e.heroBody}
                </>
              ) : (
                <>
                  <span className="text-[#ff8c37]">{t.youShip}</span>{" "}
                  {t.projectsInside}{" "}
                  <span className="text-[#ec3750]">{t.weShip}</span> {t.realPrizes}
                </>
              )}
            </p>
          </motion.div>
          {/* The first thing on the page after the ended notice: where Pixl
              players go next. Kept short so it reads at a glance. */}
          <motion.a
            href={phantomUrl("landing_hero")}
            target="_blank"
            rel="noopener noreferrer"
            className={cn(
              "group mb-4 flex w-full max-w-[21rem] items-center gap-3 border-2 border-black bg-[#0b0b0c] px-3 py-2 text-[#efeee9] sm:mb-6",
              "shadow-[4px_4px_0_#000] transition-colors duration-200 hover:bg-[#17171a] sm:max-w-md sm:px-4",
            )}
            style={{ rotate: "1.25deg" }}
            initial={{ opacity: 0, y: -16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1], delay: 0.55 }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/phantom/hack-club-flag.png"
              alt=""
              aria-hidden="true"
              className="phantom-flag w-[34px] shrink-0 brightness-[1.6] contrast-[1.05] grayscale opacity-85 sm:w-[42px]"
            />
            <span className="min-w-0 flex-1 text-left">
              <span className="block font-mono text-[9.5px] uppercase leading-[1.4] tracking-[.18em] text-[#efeee9]/60 sm:text-[10.5px]">
                {p.after} &#8594;
              </span>
              <span className="phantom-wordmark-solid mt-[2px] block text-[22px] leading-[.85] sm:text-[28px]">
                PHANTOM
              </span>
              <span className="mt-[3px] block font-sans text-[10.5px] leading-[1.3] text-[#efeee9]/70 sm:text-[12px]">
                {p.short}
              </span>
            </span>
            <span
              aria-hidden="true"
              className="shrink-0 font-pixel text-[10.5px] uppercase tracking-[.12em] text-[#efeee9]/80 sm:text-[12px]"
            >
              ENTER &#8599;
            </span>
            <span className="sr-only"> (opens in a new tab)</span>
          </motion.a>
          <motion.p
            className={cn(
              "font-pixel text-[#ec3750] text-[6rem] sm:text-[9rem] md:text-[13rem] lg:text-[16rem] select-none leading-none",
              // pixel outline plus a drop shadow, twice as thick from sm up
              "[text-shadow:2px_0_0_#16161e,-2px_0_0_#16161e,0_2px_0_#16161e,0_-2px_0_#16161e,2px_2px_0_#16161e,-2px_2px_0_#16161e,2px_-2px_0_#16161e,-2px_-2px_0_#16161e,5px_5px_0_#16161e]",
              "sm:[text-shadow:4px_0_0_#16161e,-4px_0_0_#16161e,0_4px_0_#16161e,0_-4px_0_#16161e,4px_4px_0_#16161e,-4px_4px_0_#16161e,4px_-4px_0_#16161e,-4px_-4px_0_#16161e,10px_10px_0_#16161e]",
            )}
            initial={{ opacity: 0, y: -80, scale: 0.85 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ duration: 0.8, ease: [0.22, 1, 0.36, 1], delay: 0.2 }}
          >
            Pixl
          </motion.p>
          <motion.div
            className="flex flex-col items-center w-full"
            initial={{ opacity: 0, y: 32 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.9, ease: [0.22, 1, 0.36, 1], delay: 0.7 }}
          >
            <motion.a
              href={PLAY_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="text-center font-pixel px-8 py-3 sm:px-12 sm:py-4 text-2xl sm:text-4xl md:text-5xl bg-[#F5EED2] hover:bg-[#e6dcb8] cursor-pointer text-black border-black border-r-8 border-t-2 border-l-2 border-b-8 transition-colors"
              whileHover={{ scale: 1.03 }}
              whileTap={{ scale: 0.97 }}
            >
              {t.enterGame}
            </motion.a>
            <motion.a
              href={DASH_URL}
              className="mt-4 text-center font-pixel px-6 py-2.5 sm:px-8 sm:py-3 text-lg sm:text-2xl md:text-3xl bg-black hover:bg-[#2b2b33] cursor-pointer text-[#F5EED2] border-black border-r-8 border-t-2 border-l-2 border-b-8 transition-colors"
              whileHover={{ scale: 1.03 }}
              whileTap={{ scale: 0.97 }}
            >
              {t.openDash}
            </motion.a>
            <Crew />
            {/* In the flow (not absolute) so it can never sit on the credits or
                the scroll hint; the bottom margin leaves the hint its own room. */}
            {ended && (
              <div
                className="mt-6 mb-24 flex w-full max-w-6xl flex-wrap justify-center gap-x-10 gap-y-3 px-2 sm:mb-28 lg:justify-between"
                style={{ textShadow: "0 2px 8px rgba(0,0,0,0.75)" }}
              >
                <Stat k="users" numberClassName="text-4xl sm:text-5xl md:text-6xl text-white" labelClassName="text-xs sm:text-base text-white/85" />
                <Stat k="projectsShipped" numberClassName="text-4xl sm:text-5xl md:text-6xl text-white" labelClassName="text-xs sm:text-base text-white/85" />
                <Stat k="hoursShipped" numberClassName="text-4xl sm:text-5xl md:text-6xl text-white" labelClassName="text-xs sm:text-base text-white/85" />
              </div>
            )}
          </motion.div>
        </div>
        <motion.div
          className="absolute bottom-2 sm:bottom-4 flex flex-col items-center gap-2 select-none pointer-events-none"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.8, delay: 1.4 }}
        >
          <p
            className="font-pixel text-white text-sm sm:text-lg md:text-xl uppercase tracking-widest"
            style={{ textShadow: "0 2px 6px rgba(0,0,0,0.7)" }}
          >
            {t.scrollHint}
          </p>
          <motion.svg
            width="28"
            height="28"
            viewBox="0 0 24 24"
            fill="none"
            stroke="white"
            strokeWidth="3"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="sm:w-9 sm:h-9"
            style={{ filter: "drop-shadow(0 2px 4px rgba(0,0,0,0.6))" }}
            animate={{ y: [0, 7, 0] }}
            transition={{ duration: 1.4, repeat: Infinity, ease: "easeInOut" }}
          >
            <path d="M6 9l6 6 6-6" />
          </motion.svg>
        </motion.div>
      </div>
    </div>
  );
}

"use client";

import { useEffect, type RefObject } from "react";
import { useReducedMotion } from "@/components/use-reduced-motion";

/**
 * Plays a decorative muted loop only while it is on screen, and never for
 * visitors who asked for less motion or less data (the poster stays). The
 * files are megabytes each, so pair it with preload="none": nothing downloads
 * until the video is about to be seen.
 */
export function useVideoPlayback(ref: RefObject<HTMLVideoElement | null>, enabled = true) {
  const reduceMotion = useReducedMotion();

  useEffect(() => {
    const video = ref.current;
    if (!video || !enabled) return;
    const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData;
    if (reduceMotion || saveData) {
      video.pause();
      return;
    }

    // React doesn't write the muted attribute, and an unmuted video can't autoplay.
    video.muted = true;
    let visible = false;
    const play = () => {
      if (visible) void video.play().catch(() => {});
    };
    const observer = new IntersectionObserver(([entry]) => {
      visible = !!entry?.isIntersecting;
      if (visible) play();
      else video.pause();
    });
    observer.observe(video);
    // Some mobile browsers only allow playback after a first touch.
    window.addEventListener("pointerdown", play, { passive: true });
    return () => {
      observer.disconnect();
      window.removeEventListener("pointerdown", play);
    };
  }, [ref, enabled, reduceMotion]);
}

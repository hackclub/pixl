"use client";

import { useEffect } from "react";
import Lenis from "lenis";
import { useReducedMotion } from "@/components/use-reduced-motion";

export function SmoothScroll({ children }: { children: React.ReactNode }) {
  const reduceMotion = useReducedMotion();

  useEffect(() => {
    if (reduceMotion) return;
    const lenis = new Lenis();
    let frame = 0;
    function raf(time: number) {
      lenis.raf(time);
      frame = requestAnimationFrame(raf);
    }
    frame = requestAnimationFrame(raf);

    const ro = new ResizeObserver(() => lenis.resize());
    ro.observe(document.body);

    return () => {
      cancelAnimationFrame(frame);
      lenis.destroy();
      ro.disconnect();
    };
  }, [reduceMotion]);

  return <>{children}</>;
}

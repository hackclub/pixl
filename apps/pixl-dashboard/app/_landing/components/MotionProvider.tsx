"use client";

import { MotionConfig } from "framer-motion";

/** Visitors who asked for less motion get fades only, no slides, zooms or bounces. */
export function MotionProvider({ children }: { children: React.ReactNode }) {
  return <MotionConfig reducedMotion="user">{children}</MotionConfig>;
}

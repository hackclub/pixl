"use client";

import { useEffect, useState } from "react";

/**
 * The current time, ticking once a second until `until`. It starts from the
 * server's clock (passed as a prop) so the server and first client render agree
 * and a banner has its final size in the first paint, then switches to the
 * visitor's clock after mount. Past `until` nothing ticks at all.
 */
export function useNow(serverNow: string, until: string): Date {
  const [now, setNow] = useState(() => new Date(serverNow));

  useEffect(() => {
    const end = new Date(until).getTime();
    setNow(new Date());
    if (Date.now() >= end) return;
    const id = setInterval(() => {
      const next = new Date();
      setNow(next);
      if (next.getTime() >= end) clearInterval(id);
    }, 1000);
    return () => clearInterval(id);
  }, [until]);

  return now;
}

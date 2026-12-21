// Shared loading UI. Rendered by Next.js loading.tsx boundaries the instant a
// navigation starts, so slow server components (the review page fetches
// GitHub / Hackatime / YSWS) show feedback immediately instead of a frozen tab.
// Shimmer placeholders (the fulfillment skeleton style) fade in after a beat,
// so a fast load never flashes them.

import { Card } from "@/app/_ui/ui";

export function Spinner({ label = "Loading..." }: { label?: string }) {
  return (
    <div className="hc-muted hc-skel-fade flex min-h-[60vh] flex-col items-center justify-center gap-4">
      <div className="h-1.5 w-56 max-w-[70vw] overflow-hidden rounded-full bg-[var(--sunken)]">
        <div className="h-full w-1/3 animate-[indeterminate_1.15s_ease-in-out_infinite] rounded-full bg-[var(--primary)]" />
      </div>
      <span className="hc-mono text-sm">{label}</span>
    </div>
  );
}

export function Bar({ w = "100%", h = 14 }: { w?: string | number; h?: number }) {
  return <span className="fw-skeleton-bar" style={{ width: w, height: h }} />;
}

export function Block({ w = "100%", h }: { w?: string | number; h: number }) {
  return <span className="fw-skeleton-block" style={{ width: w, height: h }} />;
}

export function CardSkeleton({ lines = 3 }: { lines?: number }) {
  return (
    <Card>
      <div className="hc-skel-fade flex flex-col gap-3" role="status" aria-label="Loading">
        {Array.from({ length: lines }).map((_, i) => (
          <Bar key={i} w={`${90 - i * 15}%`} />
        ))}
      </div>
    </Card>
  );
}

// Generic page shape: title, a row of stat tiles, then a table. Used by any
// route without its own loading.tsx.
export function PageSkeleton() {
  const widths = [62, 48, 70, 55, 40, 66, 52, 58];
  return (
    <div className="hc-skel-fade flex flex-col gap-6" role="status" aria-label="Loading page">
      <div className="flex flex-col gap-2">
        <Bar w={200} h={26} />
        <Bar w="min(480px, 75%)" />
      </div>
      <div className="hc-stat-grid">
        {[0, 1, 2, 3].map((i) => (
          <Block key={i} h={84} />
        ))}
      </div>
      <Card padding="flush">
        <div className="flex flex-col">
          {widths.map((w, i) => (
            <div key={i} className="hc-skel-row" style={{ ["--i" as string]: i }}>
              <Block w={32} h={32} />
              <Bar w={`${w}%`} />
              <Bar w={72} />
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}

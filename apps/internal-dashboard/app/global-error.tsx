"use client";

import { useEffect } from "react";
import { isStaleDeployError, reloadForStaleDeploy } from "@/app/_ui/staleDeploy";

// Catches errors thrown by the root layout itself. app/error.tsx sits inside
// that layout, so it can't. This page renders without the layout, so it uses
// plain inline styles and has no shared UI.
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const stale = isStaleDeployError(error);

  useEffect(() => {
    if (stale) reloadForStaleDeploy();
    else console.error(error);
  }, [error, stale]);

  return (
    <html lang="en">
      <body>
        <div style={{ maxWidth: 420, margin: "64px auto", padding: 24, fontFamily: "system-ui, sans-serif" }}>
          <h1 style={{ fontSize: 20 }}>{stale ? "New version deployed" : "Something broke"}</h1>
          <p>
            {stale
              ? "Reloading to pick it up. Your last click didn't go through, so do it again after the reload."
              : error.digest
                ? `Error ${error.digest} was logged.`
                : "The dashboard failed to load."}
          </p>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" onClick={() => window.location.reload()}>
              Reload page
            </button>
            {!stale && (
              <button type="button" onClick={() => reset()}>
                Try again
              </button>
            )}
          </div>
        </div>
      </body>
    </html>
  );
}

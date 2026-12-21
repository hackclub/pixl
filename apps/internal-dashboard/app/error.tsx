"use client";

import { useEffect } from "react";
import { Button, Card, EmptyState } from "@/app/_ui/ui";
import { isStaleDeployError, reloadForStaleDeploy } from "@/app/_ui/staleDeploy";

// A stale tab (see app/_ui/staleDeploy.ts) reloads once instead of showing an
// error. Layout-level errors are handled by app/global-error.tsx.
export default function Error({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const isStaleDeploy = isStaleDeployError(error);

  useEffect(() => {
    if (isStaleDeploy) reloadForStaleDeploy();
  }, [isStaleDeploy]);

  useEffect(() => {
    if (!isStaleDeploy) console.error(error);
  }, [error, isStaleDeploy]);

  return (
    <div className="mx-auto max-w-md pt-16">
      <Card>
        {isStaleDeploy ? (
          <EmptyState title="New version deployed" icon="history">
            Reloading to pick it up. Your last click didn&apos;t go through, so do it again after the reload.
          </EmptyState>
        ) : (
          <EmptyState title="Something broke" icon="important">
            {error.digest ? `Error ${error.digest} was logged.` : error.message || "Unknown error."}
          </EmptyState>
        )}
        <div className="flex justify-center gap-2">
          <Button variant="outline" onClick={() => window.location.reload()}>
            Reload page
          </Button>
          {!isStaleDeploy && <Button onClick={() => reset()}>Try again</Button>}
        </div>
      </Card>
    </div>
  );
}

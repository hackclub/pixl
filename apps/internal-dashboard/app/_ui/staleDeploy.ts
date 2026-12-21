// Shared by app/error.tsx, app/global-error.tsx, StaleDeployGuard and
// actionError.ts. Server Actions are versioned per build and this app
// auto-deploys on every push to main, so a tab left open across a deploy holds
// stale action ids. Its next call fails with one of these messages.
// See https://nextjs.org/docs/messages/failed-to-find-server-action
export const STALE_DEPLOY = /failed to find server action|was not found on the server|older or newer deployment/i;

const RELOAD_FLAG = "pixl:stale-reload";

export function isStaleDeployError(e: unknown): boolean {
  return STALE_DEPLOY.test(e instanceof Error ? e.message : String(e ?? ""));
}

// Reloads the page once per path. The sessionStorage flag stops a reload loop
// if the new build also fails. Returns true when it reloaded.
export function reloadForStaleDeploy(): boolean {
  let reloaded = false;
  try {
    reloaded = sessionStorage.getItem(RELOAD_FLAG) === location.pathname;
    sessionStorage.setItem(RELOAD_FLAG, location.pathname);
  } catch {
    // storage blocked: reload anyway
  }
  if (reloaded) return false;
  window.location.reload();
  return true;
}

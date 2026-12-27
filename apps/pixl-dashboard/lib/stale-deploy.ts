const STALE_DEPLOY = /failed to find server action|was not found on the server|older or newer deployment/i;

/** True when an error means this tab is running a build the server no longer has. */
export function isStaleDeploy(message: string): boolean {
  return STALE_DEPLOY.test(message);
}

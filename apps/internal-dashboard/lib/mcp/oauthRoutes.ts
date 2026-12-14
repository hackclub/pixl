// Shared bits for the OAuth routes: the public base URL, and the cache and
// security headers every OAuth response carries.

export function baseUrl(): string {
  const base = process.env.BASE_URL;
  if (!base) throw new Error("BASE_URL is not set");
  return base.replace(/\/+$/, "");
}

export const noStore = { "cache-control": "no-store", pragma: "no-cache" } as const;

export function oauthError(error: string, description: string, status = 400): Response {
  return Response.json({ error, error_description: description }, { status, headers: noStore });
}

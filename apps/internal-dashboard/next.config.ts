import { existsSync, readFileSync } from "node:fs";
import type { NextConfig } from "next";
// NOTE: this file must stay self-contained. The Docker runtime stage copies
// only next.config.ts (plus package.json/.next), so importing app code here
// (e.g. REDIRECT_FORM_ACTION_SOURCES from ./lib/mcp/oauth) crashes every pod
// at boot in production while working fine locally. The form-action list
// below is therefore inlined; lib/securityWiring.test.ts pins it byte-for-byte
// against REDIRECT_FORM_ACTION_SOURCES in lib/mcp/oauth.ts so it cannot drift.

// Written by the Dockerfile once per build. With a deploymentId set, a tab
// left open across a deploy does a full reload on its next navigation instead
// of calling Server Actions that no longer exist ("Failed to find Server
// Action"). Absent locally, which turns the check off in dev.
const deploymentId = existsSync(".deployment-id") ? readFileSync(".deployment-id", "utf8").trim() : undefined;

const nextConfig: NextConfig = {
  deploymentId,
  devIndicators: false,
  poweredByHeader: false,
  // Server Actions cap request bodies at 1MB by default, which is well under
  // the "max 4 MB" image-upload checks this app's own actions already
  // enforce (updateProject/updateShopItem in app/actions.ts) - a photo
  // between 1-4MB hit Next's framework-level cap first, crashing with a raw
  // "Body exceeded 1 MB limit" 500 instead of the app's friendlier message.
  // A bit of headroom above 4MB for multipart boundary/field overhead.
  experimental: {
    serverActions: {
      bodySizeLimit: "5mb",
    },
    // Keep a recently visited page in the client router cache for a short
    // while, so returning to a queue/table is instant instead of a fresh
    // server render. Mutations still revalidate their paths, and 15s keeps
    // the view close enough to live for moderation work. Off in dev so
    // edits and re-renders are always fresh.
    staleTimes:
      process.env.NODE_ENV === "production"
        ? { dynamic: 15 }
        : undefined,
  },
  async headers() {
    return [
      {
        // Generated icon sprite: the filename carries a content hash, so it
        // can be cached forever and shared across every page.
        source: "/icons-:hash.svg",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          // This admin panel shows moderation reports and PII, never
          // embeddable in a third-party frame (clickjacking).
          { key: "X-Frame-Options", value: "DENY" },
          // Restrict executable scripts to this app while allowing Next's
          // inline hydration bootstrap. A nonce policy is a separate rollout.
          { key: "Content-Security-Policy", value: "script-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "Strict-Transport-Security", value: "max-age=15552000; includeSubDomains" },
        ],
      },
      {
        // The HTML NPS exports print player-typed text as HTML on this origin. It
        // is escaped, and on top of that this policy lets only the Hack Club font load and
        // only the report's own script run, pinned by hash against
        // REPORT_SCRIPT in lib/npsReport.ts (lib/securityWiring.test.ts).
        source: "/api/nps/export/page-:name",
        headers: [
          { key: "Content-Security-Policy", value: "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src https://assets.hackclub.com; script-src 'sha256-i8FuKOFZ47PzzFPz1RG16fWBT8Hqv+JkeE9qV/uZoOY='; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" },
        ],
      },
      {
        // The public share link serves the same report, so it gets the same
        // strict policy (lib/securityWiring.test.ts pins both).
        source: "/api/nps/share/:token",
        headers: [
          { key: "Content-Security-Policy", value: "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src https://assets.hackclub.com; script-src 'sha256-i8FuKOFZ47PzzFPz1RG16fWBT8Hqv+JkeE9qV/uZoOY='; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" },
        ],
      },
      {
        // Must come AFTER the "/:path*" entry above: when two config headers
        // set the same key for a path, the last one wins. This entry is the
        // ONLY Content-Security-Policy the consent route ever sends (Next
        // replaces a route handler's same-named header with the config one),
        // so it carries the consent page's strict policy plus the one
        // exemption: Chrome applies the originating page's form-action to
        // the redirect following the Allow POST, so form-action must name
        // the trusted redirect hosts. The list is inlined (see the
        // self-contained note at the top of this file) and pinned against
        // REDIRECT_FORM_ACTION_SOURCES in lib/securityWiring.test.ts.
        // Everything else on this path keeps the strict page policy below.
        source: "/oauth/authorize",
        headers: [
          { key: "Content-Security-Policy", value: "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://claude.ai:* https://claude.com:* http://localhost:* http://127.0.0.1:* http://[::1]:*; frame-ancestors 'none'; base-uri 'none'" },
          // The global no-referrer policy makes browsers send "Origin: null"
          // on the consent form's POST, which the route's same-origin check
          // then refused ("This request came from somewhere else"), breaking
          // every Connect. same-origin keeps the real Origin on that POST and
          // still sends no Referer to any other site, including the client
          // redirect after Allow.
          { key: "Referrer-Policy", value: "same-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;

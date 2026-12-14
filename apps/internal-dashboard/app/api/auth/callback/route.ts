import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { setSessionCookie } from "@/lib/session";
import { accessFor, landingFor } from "@/lib/guard";
import { audit } from "@/lib/audit";
import { getSlackUserProfile } from "@/lib/slack";

const HCA_BASE_URL = "https://auth.hackclub.com";

interface HackClubTokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  refresh_token: string;
  scope: string;
}

interface HackClubMeResponse {
  identity: {
    id: string;
    first_name?: string;
    last_name?: string;
    primary_email?: string;
    slack_id?: string;
    verification_status?: string;
    [key: string]: unknown;
  };
  scopes: string[];
}

export async function GET(req: NextRequest) {
  const code = req.nextUrl.searchParams.get("code");
  const state = req.nextUrl.searchParams.get("state");
  const jar = await cookies();
  const expected = jar.get("pixl_oauth_state")?.value;
  jar.delete("pixl_oauth_state");
  // Set by /oauth/authorize when the person had to sign in first.
  const returnTo = jar.get("pixl_oauth_return")?.value;
  jar.delete("pixl_oauth_return");

  const fail = async (reason: string, slackId: string | null = null) => {
    await audit({
      action: "auth.login_failed",
      result: "denied",
      actorType: slackId ? "staff" : "anonymous",
      slackId,
      meta: { reason },
    }, req);
    return NextResponse.redirect(`${process.env.BASE_URL}/login?error=${reason}`);
  };

  if (!code || !state || !expected || state !== expected) return fail("state");

  const tokenRes = await fetch(`${HCA_BASE_URL}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: process.env.HCA_CLIENT_ID,
      client_secret: process.env.HCA_CLIENT_SECRET,
      redirect_uri: `${process.env.BASE_URL}/api/auth/callback`,
      code,
      grant_type: "authorization_code",
    }),
  });

  if (!tokenRes.ok) return fail("token");

  const tokens = (await tokenRes.json()) as HackClubTokenResponse;

  const meRes = await fetch(`${HCA_BASE_URL}/api/v1/me`, {
    headers: { Authorization: `Bearer ${tokens.access_token}` },
  });

  if (!meRes.ok) return fail("identity");

  const me = (await meRes.json()) as HackClubMeResponse;
  const identity = me.identity;
  const slackId = identity.slack_id;
  if (!slackId) return fail("denied");

  const fullName = [identity.first_name, identity.last_name]
    .filter(Boolean)
    .join(" ")
    .trim();
  // HCA doesn't always have a name/email on file (younger/incomplete accounts) ,
  // Slack's own directory almost always does since every admin is a real
  // workspace member, so it's a better fallback than showing the raw Slack ID.
  let name = fullName || identity.primary_email || "";
  if (!name) {
    const profile = await getSlackUserProfile(slackId);
    name = profile?.displayName || profile?.realName || profile?.name || slackId;
  }

  // Login gate: owner (ADMIN_SLACK_IDS), reviewer (admins row with review),
  // ticket helper or fulfiller. Same role resolution as every page guard, so a
  // helper/fulfiller without an admins row can sign in too.
  const access = await accessFor({ slackId, name, exp: 0 });
  if (!access) return fail("denied", slackId);

  await setSessionCookie(slackId, name);
  await audit({ action: "auth.login", result: "ok", slackId, meta: { roles: [
    access.isOwner && "owner",
    access.isReviewer && "reviewer",
    access.isHelper && "helper",
    access.isFulfiller && "fulfiller",
  ].filter(Boolean) } }, req);
  return NextResponse.redirect(`${process.env.BASE_URL}${safeReturn(returnTo) ?? landingFor(access)}`);
}

// Only ever the MCP consent page on this app, never an arbitrary URL. The
// value is concatenated into the redirect's Location header, so whitespace,
// control characters and backslashes are refused outright rather than
// relying on header encoding downstream.
function safeReturn(raw: string | undefined): string | null {
  if (!raw || !raw.startsWith("/oauth/authorize?") || raw.length > 2000) return null;
  if (/[\s\\\u0000-\u001f\u007f]/.test(raw)) return null;
  return raw;
}

import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";

// SSRF guard for tools that fetch staff-supplied URLs (supplier_link_check).
//
// Rules: lower-case the host and drop trailing dots, block in-cluster/internal
// names, resolve the name, reject if ANY resolved address is non-public, then
// connect to the vetted address only (pinned through the socket `lookup`), so a
// DNS rebind between check and connect cannot swap the target. Every redirect
// hop repeats the whole resolve-and-validate step.

export type Resolved = { address: string; family: number };
export type Resolver = (host: string) => Promise<Resolved[]>;

export const defaultResolver: Resolver = async (host) =>
  (await dns.promises.lookup(host, { all: true, verbatim: true })).map((a) => ({ address: a.address, family: a.family }));

/** Lower-case, strip IPv6 brackets and trailing dots. */
export function normalizeHost(host: string): string {
  let h = host.trim().toLowerCase();
  if (h.startsWith("[") && h.endsWith("]")) h = h.slice(1, -1);
  return h.replace(/\.+$/, "");
}

const BLOCKED_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".svc",
  ".cluster.local",
  ".home.arpa",
  ".lan",
  ".intranet",
];

/** Name-level checks (no DNS). True means the name itself is not allowed. */
export function isBlockedName(host: string): boolean {
  const h = normalizeHost(host);
  if (!h) return true;
  if (net.isIP(h)) return false; // IP literals are judged by isBlockedIp
  if (h === "localhost" || !h.includes(".")) return true; // bare single-label names (k8s short names)
  return BLOCKED_SUFFIXES.some((s) => h.endsWith(s));
}

function v4Blocked(a: number, b: number, c: number): boolean {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && c === 0) return true; // IETF protocol assignments
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast, reserved, broadcast
  return false;
}

/** Parse an IPv6 literal (no brackets) into 8 16-bit groups, or null. */
function parseV6(ip: string): number[] | null {
  const zone = ip.indexOf("%");
  let s = zone === -1 ? ip : ip.slice(0, zone);
  // Embedded dotted IPv4 tail -> two hex groups.
  const tail = s.match(/^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (tail) {
    const o = tail.slice(2).map(Number);
    if (o.some((n) => n > 255)) return null;
    s = `${tail[1]}${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...rest];
  if (groups.length !== 8) return null;
  const out = groups.map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  return out.some(Number.isNaN) ? null : out;
}

/** True when the IP literal is loopback/private/link-local/CGNAT/ULA/etc. Unparseable input is blocked. */
export function isBlockedIp(raw: string): boolean {
  const ip = normalizeHost(raw);
  const kind = net.isIP(ip.split("%")[0]);
  if (kind === 4) {
    const [a, b, c] = ip.split(".").map(Number);
    return v4Blocked(a, b, c);
  }
  if (kind === 6) {
    const g = parseV6(ip);
    if (!g) return true;
    const embedded = (hi: number, lo: number) => v4Blocked(hi >> 8, hi & 255, lo >> 8);
    if (g.every((x) => x === 0)) return true; // ::
    if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true; // ::1
    if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return embedded(g[6], g[7]); // ::ffff:a.b.c.d
    if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return embedded(g[6], g[7]); // NAT64 64:ff9b::/96
    // Everything else must be global unicast (2000::/3). This default-denies ::/8 (incl. IPv4-compatible),
    // 64:ff9b:1::/48, fe80::/10, fc00::/7, fec0::/10, ff00::/8 and all unassigned space.
    if ((g[0] & 0xe000) !== 0x2000) return true;
    if (g[0] === 0x2002) return embedded(g[1], g[2]); // 6to4 2002::/16
    if (g[0] === 0x2001 && g[1] === 0) return true; // Teredo 2001::/32 (obfuscated embedded IPv4)
    if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation 2001:db8::/32
    return false;
  }
  return true;
}

export type VetResult = { ok: true; pin: Resolved } | { ok: false; reason: "blocked_host" | "unreachable" };

/** Vet a hostname (from `URL.hostname`) and return the single address to connect to. */
export async function vetHost(hostname: string, resolve: Resolver = defaultResolver): Promise<VetResult> {
  const host = normalizeHost(hostname);
  if (isBlockedName(host)) return { ok: false, reason: "blocked_host" };
  if (net.isIP(host)) {
    return isBlockedIp(host) ? { ok: false, reason: "blocked_host" } : { ok: true, pin: { address: host, family: net.isIP(host) } };
  }
  let addrs: Resolved[];
  try {
    addrs = await resolve(host);
  } catch {
    return { ok: false, reason: "unreachable" };
  }
  if (addrs.length === 0) return { ok: false, reason: "unreachable" };
  if (addrs.some((a) => isBlockedIp(a.address))) return { ok: false, reason: "blocked_host" };
  return { ok: true, pin: addrs[0] };
}

/** A socket `lookup` that ignores the name and always answers with the vetted address. */
export function pinnedLookup(pin: Resolved) {
  return (_host: string, options: unknown, cb: (...args: unknown[]) => void) => {
    const callback = (typeof options === "function" ? options : cb) as (...args: unknown[]) => void;
    const all = typeof options === "object" && options !== null && (options as { all?: boolean }).all;
    if (all) callback(null, [{ address: pin.address, family: pin.family }]);
    else callback(null, pin.address, pin.family);
  };
}

export type HopResponse = { status: number; location: string | null; contentType: string | null; contentLength: string | null };
export type HopRequester = (url: URL, pin: Resolved) => Promise<HopResponse>;

/** One GET, TCP-connected to `pin` only. Headers are read, the body is never consumed. */
export const defaultRequester: HopRequester = (url, pin) =>
  new Promise((resolve, reject) => {
    const mod = url.protocol === "https:" ? https : http;
    const req = mod.request(
      url,
      {
        method: "GET",
        lookup: pinnedLookup(pin) as never,
        signal: AbortSignal.timeout(8000),
        headers: { "user-agent": "pixl-supplier-link-check", accept: "*/*" },
      },
      (res) => {
        const h = (k: string) => {
          const v = res.headers[k];
          return Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
        };
        const out = { status: res.statusCode ?? 0, location: h("location"), contentType: h("content-type"), contentLength: h("content-length") };
        res.destroy();
        resolve(out);
      },
    );
    req.on("error", reject);
    req.end();
  });

export type LinkCheck =
  | { error: "blocked_host" | "bad_redirect" | "too_many_redirects" | "unreachable" }
  | { finalUrl: string; status: number; ok: boolean; contentType: string | null; contentLength: number | null };

export const MAX_HOPS = 5;

/** Follow up to MAX_HOPS redirects by hand, vetting and pinning every hop. */
export async function checkLink(
  startUrl: string,
  deps: { resolve?: Resolver; request?: HopRequester } = {},
): Promise<LinkCheck> {
  const resolve = deps.resolve ?? defaultResolver;
  const request = deps.request ?? defaultRequester;
  let current: URL;
  try {
    current = new URL(startUrl);
  } catch {
    return { error: "unreachable" };
  }
  try {
    for (let hop = 0; hop < MAX_HOPS; hop++) {
      if (current.protocol !== "http:" && current.protocol !== "https:") return { error: "bad_redirect" };
      const vet = await vetHost(current.hostname, resolve);
      if (!vet.ok) return { error: vet.reason };
      const r = await request(current, vet.pin);
      if (r.status >= 300 && r.status < 400 && r.location) {
        let next: URL;
        try {
          next = new URL(r.location, current);
        } catch {
          return { error: "bad_redirect" };
        }
        if (next.protocol !== "http:" && next.protocol !== "https:") return { error: "bad_redirect" };
        current = next;
        continue;
      }
      const len = Number(r.contentLength);
      return {
        finalUrl: current.toString(),
        status: r.status,
        ok: r.status >= 200 && r.status < 300,
        contentType: r.contentType,
        contentLength: r.contentLength !== null && Number.isFinite(len) ? len : null,
      };
    }
    return { error: "too_many_redirects" };
  } catch {
    return { error: "unreachable" };
  }
}

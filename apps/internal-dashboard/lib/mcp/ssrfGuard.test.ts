import { describe, expect, test } from "bun:test";
import {
  checkLink,
  isBlockedIp,
  isBlockedName,
  pinnedLookup,
  vetHost,
  type HopRequester,
  type Resolver,
} from "./ssrfGuard";

const res = (...addrs: string[]): Resolver => async () => addrs.map((a) => ({ address: a, family: a.includes(":") ? 6 : 4 }));
const ok = (over: Partial<Awaited<ReturnType<HopRequester>>> = {}): Awaited<ReturnType<HopRequester>> => ({
  status: 200,
  location: null,
  contentType: "text/html",
  contentLength: "42",
  ...over,
});

describe("isBlockedIp", () => {
  test.each([
    "127.0.0.1", "127.1.2.3", "0.0.0.0", "0.1.2.3", "10.0.0.5", "172.16.0.1", "172.31.255.255", "192.168.1.1",
    "169.254.169.254", "100.64.0.1", "100.127.255.254", "192.0.0.1", "198.18.0.1", "224.0.0.1", "255.255.255.255",
    "::", "::1", "[::1]", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:10.1.2.3", "::ffff:169.254.169.254", "::127.0.0.1",
    "fe80::1", "febf::1", "fc00::1", "fd12:3456::1", "fec0::1", "ff02::1", "64:ff9b::7f00:1", "2002:7f00:1::1", "fe80::1%eth0",
    "192.0.2.1", "198.51.100.1", "203.0.113.1", "240.0.0.1", "2001::1", "2001:0:4136:e378:8000:63bf:3fff:fdd2", "2001:db8::1", "64:ff9b:1::1", "100::1", "4000::1", "fbff::1",
    "not-an-ip", "1:2:3",
  ])("blocks %s", (ip) => expect(isBlockedIp(ip)).toBe(true));

  test.each([
    "8.8.8.8", "1.1.1.1", "172.15.0.1", "172.32.0.1", "100.63.255.255", "100.128.0.1", "169.253.1.1",
    "2606:4700:4700::1111", "2001:4860:4860::8888", "::ffff:8.8.8.8", "64:ff9b::808:808", "2002:808:808::1",
  ])("allows %s", (ip) => expect(isBlockedIp(ip)).toBe(false));
});

describe("isBlockedName", () => {
  test.each([
    "localhost", "LOCALHOST.", "foo.localhost", "pixl-pixorpheus.ysws-pixl.svc.cluster.local", "x.cluster.local",
    "x.ysws-pixl.svc", "postgres", "redis.", "db.internal", "printer.local", "router.lan", "",
  ])("blocks %p", (h) => expect(isBlockedName(h)).toBe(true));

  test.each(["example.com", "fcc.gov", "fd.example.org", "fe80.example.com", "Example.COM."])("allows %p", (h) =>
    expect(isBlockedName(h)).toBe(false),
  );
});

describe("vetHost", () => {
  test("public name resolving to public IP is allowed and pinned", async () => {
    const r = await vetHost("example.com", res("93.184.216.34"));
    expect(r).toEqual({ ok: true, pin: { address: "93.184.216.34", family: 4 } });
  });

  test("public-looking name resolving to loopback/private/link-local is blocked", async () => {
    for (const ip of ["127.0.0.1", "10.0.0.1", "169.254.169.254", "::1", "::ffff:127.0.0.1", "fd00::1", "100.64.0.9"]) {
      expect(await vetHost("evil.example.com", res(ip))).toEqual({ ok: false, reason: "blocked_host" });
    }
  });

  test("ANY bad address in a multi-record answer blocks", async () => {
    expect(await vetHost("evil.example.com", res("93.184.216.34", "127.0.0.1"))).toEqual({ ok: false, reason: "blocked_host" });
  });

  test("bracketed IPv6 and mapped IPv4 literals are blocked without DNS", async () => {
    const boom: Resolver = async () => {
      throw new Error("resolver must not be called for literals");
    };
    for (const h of ["[::1]", "[::ffff:127.0.0.1]", "127.0.0.1", "[fe80::1]", "[fc00::1]"]) {
      expect(await vetHost(h, boom)).toEqual({ ok: false, reason: "blocked_host" });
    }
  });

  test("trailing dot and case do not dodge the name rules", async () => {
    expect(await vetHost("Pixl-Pixorpheus.ysws-pixl.svc.cluster.local.", res("8.8.8.8"))).toEqual({ ok: false, reason: "blocked_host" });
    expect(await vetHost("LOCALHOST.", res("8.8.8.8"))).toEqual({ ok: false, reason: "blocked_host" });
  });

  test("fcc.gov style names are not mistaken for ULA", async () => {
    expect((await vetHost("fcc.gov", res("23.1.2.3"))).ok).toBe(true);
  });

  test("resolver failure or empty answer is unreachable", async () => {
    expect(await vetHost("nx.example.com", async () => { throw new Error("ENOTFOUND"); })).toEqual({ ok: false, reason: "unreachable" });
    expect(await vetHost("nx.example.com", res())).toEqual({ ok: false, reason: "unreachable" });
  });
});

describe("pinnedLookup", () => {
  test("always answers with the vetted address, in both callback shapes", () => {
    const lookup = pinnedLookup({ address: "93.184.216.34", family: 4 });
    let single: unknown[] = [];
    lookup("rebinding.example.com", {}, (...a) => (single = a));
    expect(single).toEqual([null, "93.184.216.34", 4]);
    let all: unknown[] = [];
    lookup("rebinding.example.com", { all: true }, (...a) => (all = a));
    expect(all).toEqual([null, [{ address: "93.184.216.34", family: 4 }]]);
  });
});

describe("checkLink", () => {
  test("returns response details and connects to the pinned IP", async () => {
    const pins: string[] = [];
    const request: HopRequester = async (_u, pin) => {
      pins.push(pin.address);
      return ok();
    };
    const r = await checkLink("https://example.com/p", { resolve: res("93.184.216.34"), request });
    expect(r).toEqual({ finalUrl: "https://example.com/p", status: 200, ok: true, contentType: "text/html", contentLength: 42 });
    expect(pins).toEqual(["93.184.216.34"]);
  });

  test("blocked start host never reaches the network", async () => {
    let called = false;
    const request: HopRequester = async () => ((called = true), ok());
    expect(await checkLink("http://[::1]/", { resolve: res("8.8.8.8"), request })).toEqual({ error: "blocked_host" });
    expect(await checkLink("http://svc.ns.svc.cluster.local/", { resolve: res("8.8.8.8"), request })).toEqual({ error: "blocked_host" });
    expect(called).toBe(false);
  });

  test("redirect into a name that resolves privately is blocked on that hop", async () => {
    const resolve: Resolver = async (h) => [{ address: h === "good.example.com" ? "93.184.216.34" : "10.0.0.7", family: 4 }];
    const request: HopRequester = async (u) =>
      u.hostname === "good.example.com" ? ok({ status: 302, location: "https://sneaky.example.net/x" }) : ok();
    expect(await checkLink("https://good.example.com/", { resolve, request })).toEqual({ error: "blocked_host" });
  });

  test("redirect to IP literal / internal name is blocked", async () => {
    for (const loc of ["http://169.254.169.254/latest", "http://[::ffff:127.0.0.1]/", "http://redis/", "http://x.svc.cluster.local/"]) {
      const request: HopRequester = async () => ok({ status: 301, location: loc });
      expect(await checkLink("https://example.com/", { resolve: res("93.184.216.34"), request })).toEqual({ error: "blocked_host" });
    }
  });

  test("each hop is re-resolved (rebinding between hops is caught)", async () => {
    let calls = 0;
    const resolve: Resolver = async () => [{ address: ++calls === 1 ? "93.184.216.34" : "127.0.0.1", family: 4 }];
    const request: HopRequester = async () => ok({ status: 302, location: "/next" });
    expect(await checkLink("https://example.com/", { resolve, request })).toEqual({ error: "blocked_host" });
    expect(calls).toBe(2);
  });

  test("non-http redirect, redirect loop, network failure", async () => {
    const pub = res("93.184.216.34");
    expect(await checkLink("https://example.com/", { resolve: pub, request: async () => ok({ status: 302, location: "file:///etc/passwd" }) })).toEqual({ error: "bad_redirect" });
    expect(await checkLink("https://example.com/", { resolve: pub, request: async () => ok({ status: 302, location: "/again" }) })).toEqual({ error: "too_many_redirects" });
    expect(await checkLink("https://example.com/", { resolve: pub, request: async () => { throw new Error("ECONNRESET"); } })).toEqual({ error: "unreachable" });
  });

  test("redirect without Location is returned as the final response", async () => {
    const r = await checkLink("https://example.com/", { resolve: res("93.184.216.34"), request: async () => ok({ status: 304 }) });
    expect(r).toMatchObject({ status: 304, ok: false });
  });
});

// "Pro alerts (coming soon)" waitlist: validation, consent, honeypot, rate limits (per IP, IPv6 per /64, global),
// total cap, 12-month retention, deletion, disabled mode, the Upstash adapter and the API route.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BUSY, CONTACT_ERROR, DELETED, entryKey, FULL, GLOBAL_RATE_KEY, handleWaitlist, HONEYPOT_FIELD, INDEX_KEY, ipSubject, JOINED, parseContact,
  RATE_LIMIT, RETENTION_S, upstashWaitlistStore, waitlistEnv, contactId, type WaitlistStore,
} from "../lib/waitlist/waitlist";

function memStore() {
  const kv = new Map<string, { v: string; ttl: number }>();
  const zsets = new Map<string, Map<string, number>>();
  const counters = new Map<string, number>();
  const z = (k: string) => zsets.get(k) ?? zsets.set(k, new Map()).get(k)!;
  const store: WaitlistStore = {
    setEx: async (k, v, ttl) => void kv.set(k, { v, ttl }),
    del: async (k) => void kv.delete(k),
    zadd: async (k, score, m) => void z(k).set(m, score),
    zrem: async (k, m) => void z(k).delete(m),
    zpruneBelow: async (k, min) => {
      for (const [m, s] of z(k)) if (s < min) z(k).delete(m);
    },
    zcard: async (k) => z(k).size,
    incrWindow: async (k) => {
      const n = (counters.get(k) ?? 0) + 1;
      counters.set(k, n);
      return n;
    },
  };
  return { store, kv, zsets, counters, index: () => z(INDEX_KEY) };
}
const NOW = Date.parse("2026-12-04T12:00:00Z");
const ctx = (s: WaitlistStore, ipHash = "ip1", limits?: Parameters<typeof handleWaitlist>[1]["limits"]) => ({ store: s, ipHash, now: NOW, limits });

describe("contact validation", () => {
  it("accepts e-mails and Telegram usernames, normalised", () => {
    expect(parseContact("  Trader@Example.COM ")).toEqual({ kind: "email", value: "trader@example.com" });
    expect(parseContact("@Sol_Trader")).toEqual({ kind: "telegram", value: "@sol_trader" });
    expect(parseContact("sol_trader")).toEqual({ kind: "telegram", value: "@sol_trader" });
    expect(parseContact("https://t.me/sol_trader")).toEqual({ kind: "telegram", value: "@sol_trader" });
  });
  it("rejects everything else", () => {
    for (const bad of ["", "abc", "@ab", "a@b", "x@y.c", "trader@@example.com", "a..b@example.com", "1trader", "trader_", "tr__ader", "<script>@x.com", "x".repeat(300), 42, null, {}])
      expect(parseContact(bad as unknown)).toBeNull();
  });
});

describe("waitlist handler", () => {
  it("joins with consent; stores only contact, kind, consent time / version and page, expiring after 12 months", async () => {
    const m = memStore();
    const r = await handleWaitlist({ action: "join", contact: "@sol_trader", consent: true, [HONEYPOT_FIELD]: "", page: "/map/SOL" }, ctx(m.store));
    expect(r).toEqual({ status: 200, body: { ok: true, message: JOINED } });
    const id = contactId({ kind: "telegram", value: "@sol_trader" });
    const e = m.kv.get(entryKey(id))!;
    expect(JSON.parse(e.v)).toEqual({ kind: "telegram", contact: "@sol_trader", consentAt: "2026-12-04T12:00:00.000Z", consentVersion: "2026-12-08", page: "/map/SOL" });
    expect(e.ttl).toBe(31_536_000);
    expect(RETENTION_S).toBe(365 * 24 * 3600);
    expect(m.index().get(id)).toBe(NOW);
    expect([...m.kv.values()].map((x) => x.v).join(" ")).not.toMatch(/ip1|\d+\.\d+\.\d+\.\d+/);
  });
  it("refuses without consent or with an invalid contact; nothing stored", async () => {
    const m = memStore();
    expect((await handleWaitlist({ contact: "@sol_trader", consent: false }, ctx(m.store))).status).toBe(400);
    expect((await handleWaitlist({ contact: "@sol_trader" }, ctx(m.store))).status).toBe(400);
    expect(await handleWaitlist({ contact: "nope", consent: true }, ctx(m.store))).toEqual({ status: 400, body: { ok: false, error: CONTACT_ERROR } });
    expect((await handleWaitlist("x", ctx(m.store))).status).toBe(400);
    expect((await handleWaitlist({ action: "drop", contact: "@sol_trader", consent: true }, ctx(m.store))).status).toBe(400);
    expect(m.kv.size).toBe(0);
  });
  it("honeypot (an autofill-proof field name) filled: the normal answer, nothing stored, no counter", async () => {
    expect(HONEYPOT_FIELD).not.toMatch(/web|site|url|name|mail|phone|addr|company/i);
    const m = memStore();
    const r = await handleWaitlist({ contact: "@sol_trader", consent: true, [HONEYPOT_FIELD]: "http://spam" }, ctx(m.store));
    expect(r).toEqual({ status: 200, body: { ok: true, message: JOINED } });
    expect(m.kv.size).toBe(0);
    expect(m.counters.size).toBe(0);
  });
  it(`rate limit: ${RATE_LIMIT} requests per IP hash per window, then 429; other IPs unaffected`, async () => {
    const m = memStore();
    for (let i = 0; i < RATE_LIMIT; i++) expect((await handleWaitlist({ contact: `user_${i}xx@example.com`, consent: true }, ctx(m.store))).status).toBe(200);
    expect((await handleWaitlist({ contact: "late@example.com", consent: true }, ctx(m.store))).status).toBe(429);
    expect((await handleWaitlist({ contact: "late@example.com", consent: true }, ctx(m.store, "ip2"))).status).toBe(200);
  });
  it("global hourly counter across all networks: 503 once exceeded; a blocked IP does not use it up", async () => {
    const m = memStore();
    const lim = { global: 3 };
    for (let i = 0; i < 3; i++) expect((await handleWaitlist({ contact: `user_${i}xx@example.com`, consent: true }, ctx(m.store, `ip${i}`, lim))).status).toBe(200);
    expect(await handleWaitlist({ contact: "late@example.com", consent: true }, ctx(m.store, "ip9", lim))).toEqual({ status: 503, body: { ok: false, error: BUSY } });
    expect(m.counters.get(GLOBAL_RATE_KEY)).toBe(4);
    const m2 = memStore();
    for (let i = 0; i < RATE_LIMIT + 3; i++) await handleWaitlist({ contact: `u_${i}xxx@example.com`, consent: true }, ctx(m2.store, "ipX", { global: 100 }));
    expect(m2.counters.get(GLOBAL_RATE_KEY)).toBe(RATE_LIMIT);
  });
  it("total cap: new sign-ups get 503 when the list is full; delete still works; expired entries do not count", async () => {
    const m = memStore();
    const lim = { maxEntries: 2, perIp: 100 };
    await handleWaitlist({ contact: "a_user@example.com", consent: true }, ctx(m.store, "ip1", lim));
    await handleWaitlist({ contact: "b_user@example.com", consent: true }, ctx(m.store, "ip1", lim));
    expect(await handleWaitlist({ contact: "c_user@example.com", consent: true }, ctx(m.store, "ip1", lim))).toEqual({ status: 503, body: { ok: false, error: FULL } });
    expect((await handleWaitlist({ action: "delete", contact: "a_user@example.com" }, ctx(m.store, "ip1", lim))).status).toBe(200);
    expect((await handleWaitlist({ contact: "c_user@example.com", consent: true }, ctx(m.store, "ip1", lim))).status).toBe(200);
    // an index member older than 12 months (its entry has expired) is pruned before counting
    const old = memStore();
    old.index().set("stale-id", NOW - RETENTION_S * 1000 - 1);
    old.index().set("recent-id", NOW - 1000);
    expect((await handleWaitlist({ contact: "d_user@example.com", consent: true }, ctx(old.store, "ip1", lim))).status).toBe(200);
    expect([...old.index().keys()]).not.toContain("stale-id");
    expect(old.index().size).toBe(2);
  });
  it("delete removes the entry and answers the same whether or not it existed", async () => {
    const m = memStore();
    await handleWaitlist({ contact: "trader@example.com", consent: true }, ctx(m.store));
    const a = await handleWaitlist({ action: "delete", contact: "TRADER@example.com" }, ctx(m.store));
    const b = await handleWaitlist({ action: "delete", contact: "never@example.com" }, ctx(m.store));
    expect(a).toEqual({ status: 200, body: { ok: true, message: DELETED } });
    expect(b).toEqual(a);
    expect(m.kv.size).toBe(0);
    expect(m.index().size).toBe(0);
  });
});

describe("rate-limit subject (IPv6 by /64)", () => {
  it("IPv4 as is; IPv6 by its /64 in any notation; IPv4-mapped IPv6 as IPv4", () => {
    expect(ipSubject("203.0.113.7")).toBe("203.0.113.7");
    const a = ipSubject("2001:db8:1:2:3:4:5:6");
    expect(a).toBe("2001:db8:1:2::/64");
    expect(ipSubject("2001:0DB8:0001:0002:ffff::1")).toBe(a);
    expect(ipSubject("[2001:db8:1:2::abcd]")).toBe(a);
    expect(ipSubject("2001:db8:1:2::1%eth0")).toBe(a);
    expect(ipSubject("2001:db8:1:3::1")).not.toBe(a);
    expect(ipSubject("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(ipSubject("::1")).toBe("0:0:0:0::/64");
    expect(ipSubject("unknown")).toBe("unknown");
    expect(ipSubject("1:2:3")).toBe("1:2:3"); // not an address: used as given
  });
});

describe("configuration", () => {
  it("disabled without a URL + token pair (or with a non-https URL); a dedicated waitlist database wins", () => {
    expect(waitlistEnv({})).toBeNull();
    expect(waitlistEnv({ UPSTASH_REDIS_REST_URL: "https://x.upstash.io" })).toBeNull();
    expect(waitlistEnv({ UPSTASH_REDIS_REST_URL: "http://x.upstash.io", UPSTASH_REDIS_REST_TOKEN: "t" })).toBeNull();
    const e = waitlistEnv({ UPSTASH_REDIS_REST_URL: "https://x.upstash.io", UPSTASH_REDIS_REST_TOKEN: "t" })!;
    expect(e.salt).toMatch(/^[0-9a-f]{64}$/);
    expect(e.dedicated).toBe(false);
    const d = waitlistEnv({ UPSTASH_REDIS_REST_URL: "https://alerts.upstash.io", UPSTASH_REDIS_REST_TOKEN: "t", WAITLIST_REDIS_REST_URL: "https://wl.upstash.io/", WAITLIST_REDIS_REST_TOKEN: "w" })!;
    expect(d).toMatchObject({ redisUrl: "https://wl.upstash.io", redisToken: "w", dedicated: true });
  });
  it("Upstash adapter: the window counter is ONE atomic MULTI/EXEC of SET NX EX + INCR; entries are SET with EX", async () => {
    const calls: { path: string; body: unknown }[] = [];
    let n = 0;
    const f = (async (u: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      calls.push({ path: new URL(u).pathname, body });
      if (new URL(u).pathname === "/multi-exec") return new Response(JSON.stringify([{ result: n ? null : "OK" }, { result: ++n }]), { status: 200 });
      return new Response(JSON.stringify({ result: body[0] === "ZCARD" ? 7 : "OK" }), { status: 200 });
    }) as unknown as typeof fetch;
    const s = upstashWaitlistStore("https://x.upstash.io", "t", f);
    expect(await s.incrWindow("k", 3600)).toBe(1);
    expect(await s.incrWindow("k", 3600)).toBe(2);
    expect(calls.slice(0, 2)).toEqual([
      { path: "/multi-exec", body: [["SET", "k", "0", "EX", 3600, "NX"], ["INCR", "k"]] },
      { path: "/multi-exec", body: [["SET", "k", "0", "EX", 3600, "NX"], ["INCR", "k"]] },
    ]);
    await s.setEx("wl:v1:x", "{}", RETENTION_S);
    await s.zpruneBelow(INDEX_KEY, 1000);
    expect(await s.zcard(INDEX_KEY)).toBe(7);
    expect(calls.slice(2).map((c) => c.body)).toEqual([["SET", "wl:v1:x", "{}", "EX", RETENTION_S], ["ZREMRANGEBYSCORE", INDEX_KEY, "-inf", "(1000"], ["ZCARD", INDEX_KEY]]);
  });
  it("Upstash adapter: a failed transaction step is an error, not a count", async () => {
    const f = (async () => new Response(JSON.stringify([{ result: "OK" }, { error: "WRONGTYPE" }]), { status: 200 })) as unknown as typeof fetch;
    await expect(upstashWaitlistStore("https://x.upstash.io", "t", f).incrWindow("k", 60)).rejects.toThrow();
  });
});

describe("/api/waitlist route", () => {
  const ENV = { ...process.env };
  beforeEach(() => {
    vi.resetModules();
  });
  afterEach(() => {
    process.env = { ...ENV };
    vi.unstubAllGlobals();
  });
  const post = (body: unknown, origin: string | null = "http://localhost:3000", ip = "203.0.113.7") =>
    new Request("http://localhost:3000/api/waitlist", {
      method: "POST",
      headers: { "content-type": "application/json", ...(origin ? { origin } : {}), "x-forwarded-for": ip },
      body: JSON.stringify(body),
    });
  /** Upstash stand-in: records commands, answers like Redis for the ones the waitlist uses. */
  const upstash = () => {
    const cmds: unknown[][] = [];
    const counts = new Map<string, number>();
    const fetchImpl = (async (u: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      if (new URL(u).pathname === "/multi-exec") {
        for (const c of body) cmds.push(c);
        const k = body[1][1];
        counts.set(k, (counts.get(k) ?? 0) + 1);
        return new Response(JSON.stringify([{ result: "OK" }, { result: counts.get(k) }]), { status: 200 });
      }
      cmds.push(body);
      return new Response(JSON.stringify({ result: body[0] === "ZCARD" ? 0 : "OK" }), { status: 200 });
    }) as unknown as typeof fetch;
    return { cmds, counts, fetchImpl };
  };

  it("disabled mode: GET says disabled, POST answers 404 and stores nothing", async () => {
    for (const k of ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "WAITLIST_REDIS_REST_URL", "WAITLIST_REDIS_REST_TOKEN"]) delete process.env[k];
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const route = await import("../app/api/waitlist/route");
    expect(await (await route.GET()).json()).toEqual({ enabled: false });
    const r = await route.POST(post({ contact: "@sol_trader", consent: true }));
    expect(r.status).toBe(404);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("enabled: same-site origin only; valid sign-up reaches Upstash with an expiry; no-store", async () => {
    process.env.UPSTASH_REDIS_REST_URL = "https://x.upstash.io";
    process.env.UPSTASH_REDIS_REST_TOKEN = "secret-token";
    const u = upstash();
    vi.stubGlobal("fetch", u.fetchImpl);
    const route = await import("../app/api/waitlist/route");
    expect(await (await route.GET()).json()).toEqual({ enabled: true });
    expect((await route.POST(post({ contact: "@sol_trader", consent: true }, "https://evil.example"))).status).toBe(403);
    expect((await route.POST(post({ contact: "@sol_trader", consent: true }, null))).status).toBe(403);
    const ok = await route.POST(post({ contact: "@sol_trader", consent: true, page: "/map/SOL" }));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect(u.cmds.map((c) => c[0])).toEqual(["SET", "INCR", "SET", "INCR", "ZREMRANGEBYSCORE", "ZCARD", "SET", "ZADD"]);
    const entrySet = u.cmds.find((c) => c[0] === "SET" && String(c[1]).startsWith("wl:v1:"))!;
    expect(entrySet.slice(3)).toEqual(["EX", RETENTION_S]);
    expect(JSON.stringify(u.cmds)).not.toContain("203.0.113.7");
    const big = await route.POST(new Request("http://localhost:3000/api/waitlist", { method: "POST", headers: { origin: "http://localhost:3000", "content-type": "application/json" }, body: "x".repeat(5000) }));
    expect(big.status).toBe(413);
  });

  it("enabled: addresses in one IPv6 /64 share one rate-limit key", async () => {
    process.env.UPSTASH_REDIS_REST_URL = "https://x.upstash.io";
    process.env.UPSTASH_REDIS_REST_TOKEN = "secret-token";
    const u = upstash();
    vi.stubGlobal("fetch", u.fetchImpl);
    const route = await import("../app/api/waitlist/route");
    for (let i = 1; i <= RATE_LIMIT; i++) expect((await route.POST(post({ contact: `user_${i}xx@example.com`, consent: true }, undefined, `2001:db8:aa:bb::${i}`))).status).toBe(200);
    expect((await route.POST(post({ contact: "late@example.com", consent: true }, undefined, "2001:db8:aa:bb:ffff:1:2:3"))).status).toBe(429);
    expect((await route.POST(post({ contact: "late@example.com", consent: true }, undefined, "2001:db8:aa:cc::1"))).status).toBe(200);
    const perIp = [...u.counts.keys()].filter((k) => k !== GLOBAL_RATE_KEY);
    expect(perIp).toHaveLength(2);
  });

  it("enabled: a dedicated waitlist database is used instead of the alerts one", async () => {
    process.env.UPSTASH_REDIS_REST_URL = "https://alerts.upstash.io";
    process.env.UPSTASH_REDIS_REST_TOKEN = "alerts-token";
    process.env.WAITLIST_REDIS_REST_URL = "https://waitlist.upstash.io";
    process.env.WAITLIST_REDIS_REST_TOKEN = "waitlist-token";
    const hosts = new Set<string>();
    const u = upstash();
    vi.stubGlobal("fetch", (async (url: string, init: RequestInit) => {
      hosts.add(new URL(url).host);
      return u.fetchImpl(url, init);
    }) as unknown as typeof fetch);
    const route = await import("../app/api/waitlist/route");
    expect((await route.POST(post({ contact: "@sol_trader", consent: true }, undefined, "198.51.100.20"))).status).toBe(200);
    expect([...hosts]).toEqual(["waitlist.upstash.io"]);
  });

  it("enabled: a store outage is a 503, not a crash", async () => {
    process.env.UPSTASH_REDIS_REST_URL = "https://x.upstash.io";
    process.env.UPSTASH_REDIS_REST_TOKEN = "secret-token";
    vi.stubGlobal("fetch", (async () => new Response("down", { status: 500 })) as unknown as typeof fetch);
    const route = await import("../app/api/waitlist/route");
    expect((await route.POST(post({ contact: "@sol_trader", consent: true }, "http://localhost:3000", "198.51.100.9"))).status).toBe(503);
  });
});

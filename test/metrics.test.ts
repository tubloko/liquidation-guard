// Usage counts (lib/metrics, /api/m, /api/stats): week ids, the weekly-salted wallet hash (no raw address anywhere in
// the store), the event allow-list, rate limits, Do Not Track, the unconfigured no-op, the stats and their auth.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  alertSubscribers, authorized, buildStats, dayKey, handleBeacon, isoWeek, metricsEnv, optedOut, saltKey, statsToken,
  upstashMetricsStore, walletMember, weekStart, weekWalletsKey, type Cmd, type MetricsStore,
} from "../lib/metrics/metrics";
import { ACTION_NAMES, parseBeacon, routeBucket, MAX_WALLETS } from "../lib/metrics/shared";
import { syntheticKey } from "./synthetic";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const W1 = syntheticKey("metrics/wallet-01");
const W2 = syntheticKey("metrics/wallet-02");
const W3 = syntheticKey("metrics/wallet-03");
const IP = "203.0.113.9";
const NOW = Date.parse("2026-12-09T12:00:00Z"); // Wednesday of 2026-W50

/** In-memory Redis for the commands lib/metrics uses; every command is logged. HyperLogLogs are exact sets here. */
export function fakeRedis() {
  const kv = new Map<string, string>();
  const hashes = new Map<string, Map<string, number>>();
  const hll = new Map<string, Set<string>>();
  const sets = new Map<string, Set<string>>();
  const zsets = new Map<string, Set<string>>();
  const ttl = new Map<string, number>();
  const log: Cmd[] = [];
  const run = (c: Cmd): unknown => {
    const [op, k, ...a] = c.map(String);
    switch (op) {
      case "SET": {
        if (a.includes("NX") && kv.has(k)) return null;
        kv.set(k, a[0]);
        const ex = a.indexOf("EX");
        if (ex >= 0) ttl.set(k, Number(a[ex + 1]));
        return "OK";
      }
      case "GET": return kv.get(k) ?? null;
      case "INCR": { const n = Number(kv.get(k) ?? 0) + 1; kv.set(k, String(n)); return n; }
      case "EXPIRE": return ttl.set(k, Number(a[0])), 1;
      case "HINCRBY": { const h = hashes.get(k) ?? hashes.set(k, new Map()).get(k)!; h.set(a[0], (h.get(a[0]) ?? 0) + Number(a[1])); return h.get(a[0]); }
      case "HGETALL": return [...(hashes.get(k) ?? new Map())].flatMap(([f, v]) => [f, String(v)]);
      case "PFADD": { const s = hll.get(k) ?? hll.set(k, new Set()).get(k)!; const n = s.size; a.forEach((m) => s.add(m)); return s.size > n ? 1 : 0; }
      case "PFCOUNT": return hll.get(k)?.size ?? 0;
      case "SMEMBERS": return [...(sets.get(k) ?? [])];
      case "ZCARD": return zsets.get(k)?.size ?? 0;
      default: throw new Error(`fake redis: ${op}`);
    }
  };
  const store: MetricsStore = { pipeline: async (cmds) => cmds.map((c) => (log.push(c), run(c))) };
  return { store, kv, hashes, hll, sets, zsets, ttl, log, dump: () => JSON.stringify({ log, kv: [...kv], hashes: [...hashes].map(([k, v]) => [k, [...v]]), hll: [...hll].map(([k, v]) => [k, [...v]]) }) };
}

describe("calendar", () => {
  it("ISO week ids, including the year boundaries", () => {
    expect(isoWeek(NOW)).toBe("2026-W50");
    expect(isoWeek(Date.parse("2026-12-07T00:00:00Z"))).toBe("2026-W50"); // Monday
    expect(isoWeek(Date.parse("2026-12-06T23:59:59Z"))).toBe("2026-W49"); // Sunday
    expect(isoWeek(Date.parse("2027-01-01T12:00:00Z"))).toBe("2026-W53");
    expect(isoWeek(Date.parse("2027-01-04T00:00:00Z"))).toBe("2027-W01");
    expect(isoWeek(Date.parse("2024-12-30T00:00:00Z"))).toBe("2025-W01");
    expect(new Date(weekStart(NOW)).toISOString()).toBe("2026-12-07T00:00:00.000Z");
  });
});

describe("allow-list", () => {
  it("route buckets never carry the address", () => {
    expect(routeBucket(`/w/${W1}`)).toBe("/w");
    expect(routeBucket(`/w/${W1}?alert=1#x`)).toBe("/w");
    expect(routeBucket("/map/SOL")).toBe("/map");
    expect(routeBucket("/")).toBe("/");
    expect(routeBucket("/developers/")).toBe("/developers");
    expect(routeBucket("/wp-admin")).toBe("other");
  });
  it("accepts only listed events, buckets, actions and venues", () => {
    expect(parseBeacon({ e: "pv", r: "/map" })).toEqual({ e: "pv", r: "/map" });
    expect(parseBeacon({ e: "act", n: "kamino.sign" })).toEqual({ e: "act", n: "kamino.sign" });
    expect(ACTION_NAMES).toContain("marginfi.preview");
    expect(parseBeacon({ e: "wallets", w: [{ a: W1, v: ["kamino", "kamino", "jupiter"] }, { a: W2 }] })).toEqual({ e: "wallets", w: [{ a: W1, v: ["kamino", "jupiter"] }, { a: W2 }] });
    for (const bad of [
      null, [], "pv", { e: "pv", r: `/w/${W1}` }, { e: "pv", r: "/admin" }, { e: "act", n: "drift.sign" }, { e: "act", n: "jupiter.withdraw" },
      { e: "click", n: "x" }, { e: "wallets", w: [] }, { e: "wallets", w: [{ a: "not-an-address" }] }, { e: "wallets", w: [{ a: W1, v: ["binance"] }] },
      { e: "wallets", w: Array.from({ length: MAX_WALLETS + 1 }, () => ({ a: W1 })) }, { e: "wallets", w: [{ a: `${W1}<script>` }] },
    ]) expect(parseBeacon(bad)).toBeNull();
  });
});

describe("beacon handler", () => {
  const ctx = (store: MetricsStore, over: Partial<Parameters<typeof handleBeacon>[1]> = {}) => ({ store, ip: IP, now: NOW, saltCache: new Map<string, string>(), ...over });

  it("counts wallets as weekly-salted hashes: no raw address and no IP anywhere in the store", async () => {
    const r = fakeRedis();
    const c = ctx(r.store);
    expect(await handleBeacon({ e: "wallets", w: [{ a: W1, v: ["jupiter"] }, { a: W2, v: ["kamino", "jupiter"] }] }, c)).toEqual({ status: 204, counted: true });
    expect(await handleBeacon({ e: "wallets", w: [{ a: W1 }] }, c)).toEqual({ status: 204, counted: true });
    const dump = r.dump();
    for (const raw of [W1, W2, IP, "203.0.113"]) expect(dump).not.toContain(raw);
    const week = "2026-W50";
    expect(r.hll.get(weekWalletsKey(week))!.size).toBe(2);
    expect(r.hll.get(weekWalletsKey(week, "jupiter"))!.size).toBe(2);
    expect(r.hll.get(weekWalletsKey(week, "kamino"))!.size).toBe(1);
    expect(r.hll.get("m:v1:hd:2026-12-09")!.size).toBe(2);
    const salt = r.kv.get(saltKey(week))!;
    expect(salt).toMatch(/^[0-9a-f]{64}$/);
    expect(r.ttl.get(saltKey(week))).toBe(9 * 86_400);
    expect([...r.hll.get(weekWalletsKey(week))!]).toEqual(expect.arrayContaining([walletMember(salt, W1), walletMember(salt, W2)]));
    // every counter expires
    for (const k of [...r.hll.keys(), ...r.hashes.keys()]) expect(r.ttl.get(k)).toBe(70 * 86_400);
  });

  it("a new ISO week gets a new random salt, so the same wallet cannot be matched across weeks", async () => {
    const r = fakeRedis();
    const cache = new Map<string, string>();
    await handleBeacon({ e: "wallets", w: [{ a: W1 }] }, ctx(r.store, { saltCache: cache }));
    const next = NOW + 7 * 86_400_000;
    await handleBeacon({ e: "wallets", w: [{ a: W1 }] }, ctx(r.store, { now: next, saltCache: cache }));
    const [a] = [...r.hll.get(weekWalletsKey("2026-W50"))!];
    const [b] = [...r.hll.get(weekWalletsKey("2026-W51"))!];
    expect(a).not.toBe(b);
    expect(r.kv.get(saltKey("2026-W50"))).not.toBe(r.kv.get(saltKey("2026-W51")));
    expect(walletMember("s1", W1)).not.toBe(walletMember("s2", W1));
    expect(walletMember("s1", W1)).toMatch(/^[0-9a-f]{32}$/);
  });

  it("page views and action steps go to the day's hash by name; invalid beacons write nothing", async () => {
    const r = fakeRedis();
    const c = ctx(r.store);
    await handleBeacon({ e: "pv", r: "/w" }, c);
    await handleBeacon({ e: "pv", r: "/w" }, c);
    await handleBeacon({ e: "act", n: "jupiter.simulate" }, c);
    expect(Object.fromEntries(r.hashes.get(dayKey("2026-12-09"))!)).toEqual({ "pv:/w": 2, "act:jupiter.simulate": 1 });
    const before = r.log.length;
    expect(await handleBeacon({ e: "pv", r: `/w/${W3}` }, c)).toEqual({ status: 400, counted: false });
    expect(await handleBeacon({ e: "act", n: "x" }, c)).toEqual({ status: 400, counted: false });
    expect(r.log.length).toBe(before);
    expect(r.dump()).not.toContain(W3);
  });

  it("Do Not Track / Global Privacy Control: nothing is counted or touched", async () => {
    const r = fakeRedis();
    expect(await handleBeacon({ e: "pv", r: "/" }, ctx(r.store, { optOut: true }))).toEqual({ status: 204, counted: false });
    expect(r.log).toEqual([]);
    expect(optedOut(new Headers({ dnt: "1" }))).toBe(true);
    expect(optedOut(new Headers({ "sec-gpc": "1" }))).toBe(true);
    expect(optedOut(new Headers({ dnt: "0" }))).toBe(false);
  });

  it("rate limits: per network (IPv6 per /64) and global, per hour", async () => {
    const r = fakeRedis();
    const c = ctx(r.store, { limits: { perIp: 2, global: 3 } });
    expect((await handleBeacon({ e: "pv", r: "/" }, c)).status).toBe(204);
    expect((await handleBeacon({ e: "pv", r: "/" }, c)).status).toBe(204);
    expect((await handleBeacon({ e: "pv", r: "/" }, c))).toEqual({ status: 429, counted: false });
    // same /64, other address: same network
    const v6 = ctx(r.store, { ip: "2001:db8:1:2::1", limits: { perIp: 1, global: 100 }, saltCache: c.saltCache });
    expect((await handleBeacon({ e: "pv", r: "/" }, v6)).status).toBe(204);
    expect((await handleBeacon({ e: "pv", r: "/" }, { ...v6, ip: "2001:db8:1:2::ffff" })).status).toBe(429);
    // global window
    expect((await handleBeacon({ e: "pv", r: "/" }, { ...c, ip: "198.51.100.1", limits: { perIp: 9, global: 3 } }))).toEqual({ status: 503, counted: false });
    // the next hour starts fresh
    expect((await handleBeacon({ e: "pv", r: "/" }, { ...c, now: NOW + 3_600_000 })).status).toBe(204);
    expect(r.dump()).not.toContain("2001:db8");
  });
});

describe("stats", () => {
  it("this week, last week, 8 weeks; per-day rows; gate fields", async () => {
    const r = fakeRedis();
    const cache = new Map<string, string>();
    const lastWeek = NOW - 7 * 86_400_000;
    await handleBeacon({ e: "wallets", w: [{ a: W1 }, { a: W2 }, { a: W3 }] }, { store: r.store, ip: IP, now: lastWeek, saltCache: cache });
    await handleBeacon({ e: "wallets", w: [{ a: W1, v: ["kamino"] }] }, { store: r.store, ip: IP, now: NOW, saltCache: cache });
    await handleBeacon({ e: "pv", r: "/map" }, { store: r.store, ip: IP, now: NOW, saltCache: cache });
    await handleBeacon({ e: "act", n: "kamino.preview" }, { store: r.store, ip: IP, now: NOW, saltCache: cache });
    r.sets.set("subs", new Set(["100:a", "100:b", "200:a"]));
    const s = await buildStats(r.store, NOW, { alertSubscribers: await alertSubscribers(r.store), waitlist: { entries: 4 } });
    expect(s.thisWeek).toMatchObject({ week: "2026-W50", from: "2026-12-07", to: "2026-12-13", partial: true, walletsViewed: 1, pageViews: { total: 1 } });
    expect(s.thisWeek.walletsByVenue.kamino).toBe(1);
    expect(s.thisWeek.actions.kamino).toEqual({ preview: 1, simulate: 0, sign: 0 });
    expect(s.thisWeek.days.map((d) => d.date)).toEqual(["2026-12-07", "2026-12-08", "2026-12-09"]);
    expect(s.thisWeek.days[2]).toEqual({ date: "2026-12-09", walletsViewed: 1, pageViews: 1 });
    expect(s.lastWeek).toMatchObject({ week: "2026-W49", partial: false, walletsViewed: 3 });
    expect(s.lastWeek.days).toHaveLength(7);
    expect(s.weeks.map((w) => w.week)).toEqual(["2026-W43", "2026-W44", "2026-W45", "2026-W46", "2026-W47", "2026-W48", "2026-W49", "2026-W50"]);
    expect(s.weeks[0]).not.toHaveProperty("days");
    expect(s.alertSubscribers).toEqual({ subscriptions: 3, chats: 2 });
    expect(s.gate).toEqual({ by: "2027-01-31", weeklyActiveWallets: { target: 100, lastWeek: 3, thisWeek: 1 }, alertChats: { target: 50, now: 2 } });
    expect(JSON.stringify(s)).not.toContain(W1);
  });
});

describe("env, auth, adapter", () => {
  it("metrics storage: METRICS_* first, then the waitlist's own database; never the alerts' by default; none → off", () => {
    expect(metricsEnv({})).toBeNull();
    expect(metricsEnv({ METRICS_REDIS_REST_URL: "http://plain", METRICS_REDIS_REST_TOKEN: "t" })).toBeNull();
    expect(metricsEnv({ METRICS_REDIS_REST_URL: "https://m.upstash.io/", METRICS_REDIS_REST_TOKEN: "t" })).toEqual({ url: "https://m.upstash.io", token: "t", dedicated: true });
    // never the alerts' database by default (its quota keeps the alerts running)
    expect(metricsEnv({ UPSTASH_REDIS_REST_URL: "https://u.upstash.io", UPSTASH_REDIS_REST_TOKEN: "u" })).toBeNull();
    expect(metricsEnv({ WAITLIST_REDIS_REST_URL: "https://w.upstash.io", WAITLIST_REDIS_REST_TOKEN: "w", UPSTASH_REDIS_REST_URL: "https://u.upstash.io", UPSTASH_REDIS_REST_TOKEN: "u" })).toEqual({ url: "https://w.upstash.io", token: "w", dedicated: false });
  });
  it("STATS_TOKEN must be at least 24 characters; bearer compared exactly", () => {
    expect(statsToken({})).toBeNull();
    expect(statsToken({ STATS_TOKEN: "short" })).toBeNull();
    const t = "x".repeat(32);
    expect(statsToken({ STATS_TOKEN: t })).toBe(t);
    expect(authorized(`Bearer ${t}`, t)).toBe(true);
    expect(authorized(`Bearer ${t}y`, t)).toBe(false);
    expect(authorized(t, t)).toBe(false);
    expect(authorized(null, t)).toBe(false);
  });
  it("Upstash adapter: one /pipeline request with the bearer token; any error throws", async () => {
    const calls: [string, RequestInit][] = [];
    const ok = (async (u: string, init: RequestInit) => (calls.push([u, init]), new Response(JSON.stringify([{ result: 1 }, { result: "OK" }])))) as unknown as typeof fetch;
    expect(await upstashMetricsStore("https://x.upstash.io/", "k", ok).pipeline([["INCR", "a"], ["SET", "b", "1"]])).toEqual([1, "OK"]);
    expect(calls[0][0]).toBe("https://x.upstash.io/pipeline");
    expect((calls[0][1].headers as Record<string, string>).authorization).toBe("Bearer k");
    const bad = (async () => new Response(JSON.stringify([{ result: 1 }, { error: "ERR" }]))) as unknown as typeof fetch;
    await expect(upstashMetricsStore("https://x.upstash.io", "k", bad).pipeline([["INCR", "a"], ["INCR", "b"]])).rejects.toThrow();
    await expect(upstashMetricsStore("https://x.upstash.io", "k", (async () => new Response("", { status: 500 })) as unknown as typeof fetch).pipeline([["INCR", "a"]])).rejects.toThrow();
  });
});

describe("/api/m and /api/stats routes", () => {
  const ENV = { ...process.env };
  const KEYS = ["METRICS_REDIS_REST_URL", "METRICS_REDIS_REST_TOKEN", "WAITLIST_REDIS_REST_URL", "WAITLIST_REDIS_REST_TOKEN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "STATS_TOKEN"];
  const TOKEN = "test-stats-token-0123456789abcdef";
  beforeEach(() => {
    vi.resetModules();
    for (const k of KEYS) delete process.env[k];
  });
  afterEach(() => {
    process.env = { ...ENV };
    vi.unstubAllGlobals();
  });
  const beacon = (b: unknown, headers: Record<string, string> = {}) =>
    new Request("http://localhost:3000/api/m", { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:3000", "x-forwarded-for": IP, ...headers }, body: typeof b === "string" ? b : JSON.stringify(b) });
  /** Routes the Upstash /pipeline calls to a fake Redis. */
  const upstash = (r: ReturnType<typeof fakeRedis>) => {
    const f = vi.fn(async (_u: string, init: RequestInit) => {
      const cmds = JSON.parse(String(init.body)) as Cmd[];
      const res = await r.store.pipeline(cmds);
      return new Response(JSON.stringify(res.map((result) => ({ result }))));
    });
    vi.stubGlobal("fetch", f);
    return f;
  };

  it("unconfigured: the beacon answers 204 and makes no outgoing request; stats are 404", async () => {
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    const m = await import("../app/api/m/route");
    const r = await m.POST(beacon({ e: "pv", r: "/" }));
    expect(r.status).toBe(204);
    expect(r.headers.get("x-metrics")).toBe("off");
    expect(f).not.toHaveBeenCalled();
    const s = await import("../app/api/stats/route");
    expect((await s.GET(new Request("http://localhost:3000/api/stats", { headers: { authorization: `Bearer ${TOKEN}` } }))).status).toBe(404);
  });

  it("configured: origin check, DNT, size cap, bad JSON, counted beacon", async () => {
    process.env.METRICS_REDIS_REST_URL = "https://m.upstash.io";
    process.env.METRICS_REDIS_REST_TOKEN = "k";
    const r = fakeRedis();
    const f = upstash(r);
    const m = await import("../app/api/m/route");
    expect((await m.POST(beacon({ e: "pv", r: "/" }, { origin: "https://evil.example" }))).status).toBe(403);
    expect((await m.POST(beacon({ e: "pv", r: "/" }, { dnt: "1" }))).status).toBe(204);
    expect(f).not.toHaveBeenCalled();
    expect((await m.POST(beacon("x".repeat(5000)))).status).toBe(413);
    expect((await m.POST(beacon("{nope"))).status).toBe(400);
    expect((await m.POST(beacon({ e: "nope" }))).status).toBe(400);
    expect((await m.POST(beacon({ e: "wallets", w: [{ a: W1, v: ["phoenix"] }] }))).status).toBe(204);
    expect(r.hll.get(weekWalletsKey(isoWeek(Date.now()), "phoenix"))?.size).toBe(1);
    expect(r.dump()).not.toContain(W1);
    expect(r.dump()).not.toContain(IP);
  });

  it("stats: 401 without the right bearer, 200 JSON with it", async () => {
    process.env.STATS_TOKEN = TOKEN;
    process.env.METRICS_REDIS_REST_URL = "https://m.upstash.io";
    process.env.METRICS_REDIS_REST_TOKEN = "k";
    upstash(fakeRedis());
    const s = await import("../app/api/stats/route");
    const get = (auth?: string) => s.GET(new Request("http://localhost:3000/api/stats", { headers: auth ? { authorization: auth } : {} }));
    expect((await get()).status).toBe(401);
    expect((await get(`Bearer ${TOKEN.slice(0, -1)}`)).status).toBe(401);
    expect((await get(TOKEN)).status).toBe(401);
    const ok = await get(`Bearer ${TOKEN}`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    const j = await ok.json();
    expect(j).toMatchObject({ version: 1, thisWeek: { walletsViewed: 0 }, alertSubscribers: null, waitlist: null });
    expect(j.weeks).toHaveLength(8);
  });

  it("never logs bodies, addresses or IPs", () => {
    for (const f of ["app/api/m/route.ts", "app/api/stats/route.ts", "lib/metrics/metrics.ts", "lib/metrics/shared.ts", "lib/metrics/client.ts"])
      expect(fs.readFileSync(path.join(ROOT, f), "utf8")).not.toMatch(/console\./);
  });
});

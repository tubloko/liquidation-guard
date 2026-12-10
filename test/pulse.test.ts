// Market pulse: the 10-min liquidation series (lib/pulse/series.ts), the level model (lib/pulse/model.ts), the owner
// ping (lib/pulse/ping.ts), links and the server loader's no-data path (lib/pulse/load.ts).
import { describe, expect, it } from "vitest";
import { addToSeries, BUCKET_S, ID_KEEP_S, KEEP_BUCKETS, parseSeries, scopesOf, seedSeries, type LiqSeries } from "@/lib/pulse/series";
import {
  computePulse,
  liqFromFeed,
  liqFromSeries,
  liqLevel,
  maxLevel,
  median,
  nearestWall,
  priceLevel,
  priceMoves,
  PULSE_T,
  reasonLine,
  type Pulse,
} from "@/lib/pulse/model";
import { INITIAL_PING, parsePingState, pingEnv, pingMessage, REARM_MS, runPulsePing, stepPing, type PingState } from "@/lib/pulse/ping";
import { pulseLinks } from "@/lib/pulse/links";
import { pctSigned, usdShort } from "@/lib/pulse/text";
import { loadPulseInputs } from "@/lib/pulse/load";
import { emptyFeed, KEEP_PER_VENUE, type FeedEvent, type LiqFeed } from "@/lib/liqHistory/feed";
import type { HistoryRow } from "@/lib/data/history";
import type { MarketMap } from "@kroklabs/core/map/schema";
import type { LiqVenue } from "@/lib/liqHistory/types";

const NOW_S = Date.UTC(2026, 11, 10, 12, 5) / 1000; // 12:05Z
const NOW = NOW_S * 1000;
let seq = 0;
const ev = (time: number, sizeUsd: number, market = "SOL", venue: LiqVenue = "jupiter", side: "long" | "short" | null = "long"): FeedEvent => ({
  id: (seq++).toString(16).padStart(16, "0"),
  venue,
  time,
  market,
  ...(side ? { side } : {}),
  sizeUsd,
  penaltyUsd: 1,
  kind: "full",
  source: "event",
});
const side = (usd: number) => ({ usd, n: 1, collateralUsd: 0 });
const row = (ms: number, mark: number): HistoryRow => ({ t: new Date(ms).toISOString(), mark, long: side(1e6), short: side(1e5) });
/** Rows every 10 min from `fromMs` to `toMs`, mark from `mark(t)`. */
const rows = (fromMs: number, toMs: number, mark: (t: number) => number) => {
  const out: HistoryRow[] = [];
  for (let t = fromMs; t <= toMs; t += 600_000) out.push(row(t, mark(t)));
  return out;
};
const FULL = 0b11111;

/** A series of `days` days ending at NOW, every bucket read, `usdPerBucket(i)` USD in SOL. */
function series(days: number, usdPerBucket: (bucketStartS: number) => number, cov = FULL): LiqSeries {
  const end = Math.floor(NOW_S / BUCKET_S) * BUCKET_S;
  const len = days * 144;
  const start = end - (len - 1) * BUCKET_S;
  const s: LiqSeries = {
    version: 1,
    generatedAt: new Date(NOW).toISOString(),
    bucketS: BUCKET_S,
    start,
    cov: new Array(len).fill(cov),
    n: { all: new Array(len).fill(0), SOL: new Array(len).fill(0), BTC: new Array(len).fill(0), ETH: new Array(len).fill(0) },
    usd: { all: new Array(len).fill(0), SOL: new Array(len).fill(0), BTC: new Array(len).fill(0), ETH: new Array(len).fill(0) },
    recent: [],
  };
  for (let i = 0; i < len; i++) {
    const u = usdPerBucket(start + i * BUCKET_S);
    s.usd.all[i] = s.usd.SOL[i] = u;
    s.n.all[i] = s.n.SOL[i] = u > 0 ? 1 : 0;
  }
  return s;
}

describe("liquidation series (lib/pulse/series.ts)", () => {
  it("counts each event once in its 10-min bucket and in every scope it touches", () => {
    const a = ev(NOW_S - 100, 1000, "SOL");
    const b = ev(NOW_S - 100, 500, "SOL/USDC", "kamino", null);
    const c = ev(NOW_S - 700, 200, "BTC");
    const s = addToSeries(null, [a, b, c, a], [{ venue: "jupiter", from: NOW_S - 900, to: NOW_S }], NOW_S, "x");
    const last = s.cov.length - 1;
    expect(s.usd.all[last]).toBe(1500);
    expect(s.usd.SOL[last]).toBe(1500);
    expect(s.n.all[last]).toBe(2);
    expect(s.usd.BTC[last - 1]).toBe(200);
    expect(s.cov[last]).toBe(1); // jupiter = bit 0
    // the same ids again in the next run (overlapping scan window) are not counted twice
    const s2 = addToSeries(s, [a, c], [{ venue: "kamino", from: NOW_S - 300, to: NOW_S }], NOW_S, "y");
    expect(s2.usd.all[s2.cov.length - 1]).toBe(1500);
    expect(s2.cov[s2.cov.length - 1]).toBe(0b11); // jupiter | kamino
  });

  it("scopes: perps by market; lending pairs by leg (JitoSOL counts as SOL)", () => {
    expect(scopesOf({ market: "SOL", side: "long" })).toEqual(["all", "SOL"]);
    expect(scopesOf({ market: "JitoSOL/USDC" })).toEqual(["all", "SOL"]);
    expect(scopesOf({ market: "XAU", side: "short" })).toEqual(["all"]);
  });

  it("keeps 8 days of buckets and 8 h of ids; parses back what it writes; refuses a bad shape", () => {
    const old = ev(NOW_S - 9 * 86400, 1, "SOL");
    const recent = ev(NOW_S - 60, 2, "SOL");
    const s = addToSeries(null, [old, recent], [{ venue: "gmtrade", from: NOW_S - 9 * 86400, to: NOW_S }], NOW_S, "x");
    expect(s.cov.length).toBe(KEEP_BUCKETS);
    expect(s.usd.all.reduce((a, b) => a + b, 0)).toBe(2);
    expect(s.recent.every(([, t]) => t >= NOW_S - ID_KEEP_S)).toBe(true);
    expect(parseSeries(JSON.parse(JSON.stringify(s)))).toEqual(s);
    expect(parseSeries({ ...s, version: 2 })).toBeNull();
    expect(parseSeries({ ...s, usd: { ...s.usd, SOL: [1] } })).toBeNull();
    expect(parseSeries({ ...s, start: s.start + 1 })).toBeNull();
    expect(JSON.stringify(s)).not.toMatch(/[1-9A-HJ-NP-Za-km-z]{32,}/); // the workflow's address check
  });

  it("seeds from the feed: a venue at the cap counts as read only from its oldest kept event", () => {
    const feed: LiqFeed = emptyFeed();
    const evs: FeedEvent[] = [];
    for (let i = 0; i < KEEP_PER_VENUE; i++) evs.push(ev(NOW_S - 3600 + i * 30, 100, "SOL")); // jupiter at the cap, 1 h
    feed.events = evs;
    feed.venues.jupiter = { scannedTo: NOW_S, runs: [{ at: NOW_S, from: NOW_S - 6 * 3600, to: NOW_S, listed: 1, checked: 1 }] };
    feed.venues.kamino = { scannedTo: NOW_S, runs: [{ at: NOW_S, from: NOW_S - 6 * 3600, to: NOW_S, listed: 1, checked: 1 }] };
    const s = seedSeries(feed, NOW_S, "x");
    const idx = (t: number) => (Math.floor(t / BUCKET_S) * BUCKET_S - s.start) / BUCKET_S;
    expect(s.cov[idx(NOW_S - 5 * 3600)]).toBe(0b10); // kamino only (bit 1): jupiter's events before its oldest are lost
    expect(s.cov[idx(NOW_S - 60)] & 1).toBe(1);
    expect(s.usd.all.reduce((a, b) => a + b, 0)).toBe(100 * KEEP_PER_VENUE);
  });
});

describe("pulse model (lib/pulse/model.ts)", () => {
  it("median", () => {
    expect(median([])).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
  });

  it("series: last hour, last 24 h and the 7-day baselines", () => {
    const s = series(8, () => 10_000); // $60k per hour, steady
    const l = liqFromSeries(s, NOW_S);
    expect(l.source).toBe("series");
    expect(l.scope.all.h1).toEqual({ count: 6, usd: 60_000, partial: false });
    expect(l.scope.all.h24?.usd).toBe(1_440_000);
    expect(l.scope.all.base1h).toBe(60_000);
    expect(l.scope.all.base24h).toBeCloseTo(1_440_000);
    expect(l.scope.BTC.h1?.usd).toBe(0);
  });

  it("series: no baseline with less than a day of history; partial when a bucket was not read; stale data is not used", () => {
    const short = series(1, () => 1000);
    expect(liqFromSeries(short, NOW_S).scope.all.base1h).toBeNull();
    const gap = series(8, () => 1000);
    gap.cov[gap.cov.length - 3] = 0;
    expect(liqFromSeries(gap, NOW_S).scope.all.h1?.partial).toBe(true);
    const stale = liqFromSeries(series(8, () => 1000), NOW_S + PULSE_T.liqStaleS + 700);
    expect(stale.scope.all.h1).toBeNull();
    expect(stale.dataEndS).not.toBeNull();
  });

  it("feed fallback: totals without a baseline, a lower bound when a venue lost events to its cap", () => {
    const feed = emptyFeed();
    feed.venues.jupiter = { scannedTo: NOW_S, runs: [{ at: NOW_S, from: NOW_S - 2 * 86400, to: NOW_S, listed: 1, checked: 1 }] };
    for (const v of ["kamino", "marginfi", "jlend", "gmtrade"] as const) feed.venues[v] = { scannedTo: NOW_S, runs: [{ at: NOW_S, from: NOW_S - 2 * 86400, to: NOW_S, listed: 1, checked: 1 }] };
    feed.events = [ev(NOW_S - 600, 1_000_000), ev(NOW_S - 7200, 500_000)];
    const l = liqFromFeed(feed, NOW_S);
    expect(l.scope.all.h1).toEqual({ count: 1, usd: 1_000_000, partial: false });
    expect(l.scope.all.h24).toEqual({ count: 2, usd: 1_500_000, partial: false });
    expect(l.scope.all.base1h).toBeNull();
    feed.events = Array.from({ length: KEEP_PER_VENUE }, (_, i) => ev(NOW_S - 1800 + i, 10_000));
    expect(liqFromFeed(feed, NOW_S).scope.all.h1?.partial).toBe(true);
  });

  it("price moves from the rows; stale rows give nothing", () => {
    const r = rows(NOW - 25 * 3_600_000, NOW - 5 * 60_000, (t) => (t > NOW - 3_600_000 ? 94 : 100));
    const pm = priceMoves(r, NOW);
    expect(pm.mark).toBe(94);
    expect(pm.move1h).toBeCloseTo(-0.06);
    expect(pm.move24h).toBeCloseTo(-0.06);
    expect(priceMoves(r, NOW + 2 * 3_600_000).mark).toBeNull();
    expect(priceMoves([], NOW)).toEqual({ mark: null, move1h: null, move24h: null });
  });

  it("liquidation thresholds: with a baseline (×3 / ×2 and the floor) and without (floor × 1.5)", () => {
    expect(liqLevel(2_100_000, 500_000, "all")).toBe("hot"); // ≥ max(2M, 1.5M)
    expect(liqLevel(1_900_000, 500_000, "all")).toBe("active"); // < 2M floor
    expect(liqLevel(5_000_000, 2_000_000, "all")).toBe("active"); // < 3 × 2M
    expect(liqLevel(900_000, 100_000, "all")).toBe("calm"); // < 1M floor
    expect(liqLevel(3_000_000, null, "all")).toBe("hot");
    expect(liqLevel(2_900_000, null, "all")).toBe("active");
    expect(liqLevel(1_400_000, null, "all")).toBe("calm");
    expect(liqLevel(800_000, null, "ETH")).toBe("hot"); // ETH floor 0.5M × 1.5
    expect(liqLevel(null, 1, "all")).toBeNull();
  });

  it("price thresholds and the higher of the two", () => {
    expect(priceLevel(-0.05, 0)).toBe("hot");
    expect(priceLevel(0.03, 0)).toBe("active");
    expect(priceLevel(0.001, -0.1)).toBe("active");
    expect(priceLevel(0.001, -0.09)).toBe("calm");
    expect(priceLevel(0.01, 0.02)).toBe("calm");
    expect(priceLevel(null, null)).toBeNull();
    expect(maxLevel(null, "calm", "active")).toBe("active");
    expect(maxLevel(null, null)).toBeNull();
  });

  it("nearest of the biggest walls, ahead of the mark", () => {
    const map: MarketMap = {
      schema: 1,
      market: "SOL",
      generatedAt: new Date(NOW - 600_000).toISOString(),
      mark: 100,
      start: 80,
      step: 1,
      nBuckets: 40,
      slot: 1,
      scannedAccounts: 1,
      buckets: [
        [10, 5_000_000, 10, 0, 0], // longs at 90.5
        [17, 1_000_000, 3, 0, 0], // longs at 97.5 (nearest)
        [26, 0, 0, 2_000_000, 4], // shorts at 106.5
      ],
      overflow: { below: { longUsd: 0, longN: 0, shortUsd: 0, shortN: 0 }, above: { longUsd: 0, longN: 0, shortUsd: 0, shortN: 0 } },
      totals: { long: side(6e6), short: side(2e6) },
    };
    const w = nearestWall(map, NOW, 100)!;
    expect(w.side).toBe("long");
    expect(w.price).toBeCloseTo(97.5);
    expect(w.dist).toBeCloseTo(-0.025);
    expect(nearestWall({ ...map, generatedAt: new Date(NOW - 4 * 3_600_000).toISOString() }, NOW)).toBeNull();
    expect(nearestWall(null, NOW)).toBeNull();
  });

  it("no data at all: no level, empty reason (the chip hides)", () => {
    const p = computePulse({ nowMs: NOW });
    expect(p.level).toBeNull();
    expect(p.reason).toBe("");
    expect(p.lead).toBe("SOL");
    expect(p.liq.source).toBeNull();
  });

  it("price only (before the release): level from the moves, the reason names the lead market", () => {
    const p = computePulse({
      nowMs: NOW,
      rows: {
        SOL: rows(NOW - 25 * 3_600_000, NOW, () => 100),
        BTC: rows(NOW - 25 * 3_600_000, NOW, (t) => (t > NOW - 3_600_000 ? 103 : 100)),
      },
    });
    expect(p.level).toBe("active");
    expect(p.lead).toBe("BTC");
    expect(p.reason).toBe("BTC +3.0% in 1 h");
    expect(p.markets.find((m) => m.symbol === "ETH")?.level).toBeNull();
  });

  it("a hot hour: $4.2M against a $0.84M usual hour, SOL −6.1%", () => {
    const end = Math.floor(NOW_S / BUCKET_S) * BUCKET_S;
    const s = series(8, (b) => (b > end - 3600 ? 700_000 : 140_000));
    const p = computePulse({ nowMs: NOW, series: s, rows: { SOL: rows(NOW - 25 * 3_600_000, NOW, (t) => (t > NOW - 3_600_000 ? 93.9 : 100)) } });
    expect(p.level).toBe("hot");
    expect(p.liq.h1?.usd).toBe(4_200_000);
    expect(p.liq.base1h).toBe(840_000);
    expect(p.reason).toBe("$4.2M liquidated in 1 h · 5× usual · SOL −6.1% in 1 h");
    expect(p.markets[0].level).toBe("hot");
  });

  it("reason: a partial total is a lower bound; a 24 h move is named when the hour is quiet", () => {
    const base: Pick<Pulse, "liq" | "markets" | "lead"> = {
      lead: "SOL",
      liq: { source: "feed", dataAt: null, h1: { count: 3, usd: 1_234_567, partial: true }, h24: null, base1h: null, ratio1h: null, base24h: null, ratio24h: null },
      markets: [{ symbol: "SOL", level: "active", mark: 90, move1h: 0.004, move24h: -0.121, liq1h: null, liq24h: null, base1h: null, ratio1h: null, wall: null }],
    };
    expect(reasonLine(base)).toBe("≥ $1.2M liquidated in 1 h · SOL −12.1% in 24 h");
  });

  it("holds a level for three readings: a one-reading blip stays shown ~30 min, with its reason", () => {
    const blip = (back: number) =>
      computePulse({ nowMs: NOW, rows: { SOL: rows(NOW - 25 * 3_600_000, NOW, (t) => (t === NOW - back * 600_000 ? 106 : 100)) } });
    const p = blip(1); // the reading 10 min ago was +6% on the hour; now it is flat again
    expect(p.level).toBe("hot");
    expect(p.held).toBe(true);
    expect(p.reason).toBe("SOL +6.0% in 1 h");
    expect(p.markets[0].move1h).toBeCloseTo(0); // the numbers stay the newest
    expect(blip(3).level).toBe("calm");
    expect(blip(3).held).toBeUndefined();
  });

  it("number formats", () => {
    expect(usdShort(4_200_000)).toBe("$4.2M");
    expect(usdShort(999_700)).toBe("$1.0M");
    expect(usdShort(310_400)).toBe("$310k");
    expect(usdShort(950)).toBe("$950");
    expect(pctSigned(-0.061)).toBe("−6.1%");
    expect(pctSigned(0.03)).toBe("+3.0%");
    expect(pctSigned(-0.00001)).toBe("0.0%");
  });
});

describe("owner ping (lib/pulse/ping.ts)", () => {
  const H = 3_600_000;
  it("fires once on Hot, holds through a flicker, re-arms after an hour below Hot and the cool-down", () => {
    let s: PingState = { ...INITIAL_PING };
    const step = (level: Parameters<typeof stepPing>[1], t: number) => {
      const r = stepPing(s, level, t);
      s = r.next;
      return r.fire;
    };
    expect(step("calm", 0)).toBe(false);
    expect(step("hot", 10 * 60_000)).toBe(true);
    expect(step("hot", 15 * 60_000)).toBe(false);
    expect(step("active", 20 * 60_000)).toBe(false); // flicker
    expect(step("hot", 25 * 60_000)).toBe(false);
    expect(step(null, 30 * 60_000)).toBe(false); // no data: unchanged
    expect(s.armed).toBe(false);
    expect(step("calm", 40 * 60_000)).toBe(false);
    expect(step("calm", 40 * 60_000 + REARM_MS)).toBe(false);
    expect(s.armed).toBe(true);
    expect(step("hot", 2 * H)).toBe(false); // armed, but inside the 4 h cool-down
    expect(step("hot", 4 * H + 10 * 60_000)).toBe(true);
  });

  it("a bigger wave while disarmed: one more message at ≥ 2× the last severity, ≥ 1 h after it", () => {
    let s: PingState = { ...INITIAL_PING };
    const step = (t: number, sev: number) => {
      const r = stepPing(s, "hot", t, 4 * H, sev);
      s = r.next;
      return r.bigger ? "bigger" : r.fire ? "fire" : "-";
    };
    expect(step(0, 1.5)).toBe("fire");
    expect(step(30 * 60_000, 4)).toBe("-"); // bigger, but within the hour
    expect(step(70 * 60_000, 2.9)).toBe("-"); // after the hour, < 2 × 1.5
    expect(step(80 * 60_000, 3.1)).toBe("bigger");
    expect(s.lastSev).toBe(3.1);
    expect(step(150 * 60_000, 5)).toBe("-");
  });

  it("state survives a bad stored value", () => {
    expect(parsePingState(null)).toEqual(INITIAL_PING);
    expect(parsePingState("{bad")).toEqual(INITIAL_PING);
    expect(parsePingState(JSON.stringify({ lastAt: 5, armed: false, belowSince: "x" }))).toEqual({ lastAt: 5, armed: false, belowSince: null, lastSev: null });
  });

  it("env: off by default; cool-down hours bounded", () => {
    expect(pingEnv({}).enabled).toBe(false);
    expect(pingEnv({ PULSE_PING: "ON" }).enabled).toBe(true);
    expect(pingEnv({ PULSE_PING: "on", PULSE_PING_COOLDOWN_H: "6" }).cooldownMs).toBe(6 * H);
    expect(pingEnv({ PULSE_PING: "on", PULSE_PING_COOLDOWN_H: "0.1" }).cooldownMs).toBe(4 * H);
  });

  const hot = (): Pulse =>
    computePulse({
      nowMs: Date.UTC(2026, 11, 4, 23, 12),
      rows: { SOL: rows(Date.UTC(2026, 11, 3, 22), Date.UTC(2026, 11, 4, 23, 10), (t) => (t > Date.UTC(2026, 11, 4, 22, 10) ? 54 : 62)) },
    });

  it("message: level, reason, map / replay / card links; HTML escaped", () => {
    const p = hot();
    const msg = pingMessage({ ...p, reason: `${p.reason} <b>&` }, "https://kroklabs.com/");
    expect(msg).toContain("🔥 <b>Market: Hot</b> · time to post");
    expect(pingMessage(p, "", true)).toContain("· bigger wave");
    expect(msg).toContain("SOL −12.9% in 1 h &lt;b&gt;&amp;");
    expect(msg).toContain("Map: https://kroklabs.com/map/SOL");
    expect(msg).toContain("Replay: https://kroklabs.com/map/SOL/replay/2026-12-04T22/2026-12-04T2310");
    expect(msg).toContain("Card: https://kroklabs.com/map/SOL/replay/2026-12-04T22/2026-12-04T2310/opengraph-image");
    expect(msg).not.toMatch(/<(?!\/?b>)/);
  });

  it("runPulsePing: off, sent and stored, a failed send keeps the state for the next run", async () => {
    const mem = new Map<string, string>();
    const store = { get: async (k: string) => mem.get(k) ?? null, set: async (k: string, v: string) => void mem.set(k, v) };
    const sent: string[] = [];
    const env = { enabled: true, cooldownMs: 4 * H };
    expect((await runPulsePing({ env: { ...env, enabled: false }, store, send: async (m) => void sent.push(m), pulse: async () => hot(), site: "" })).status).toBe("off");
    expect((await runPulsePing({ env, store, send: null, pulse: async () => hot(), site: "" })).status).toBe("off");
    const fail = await runPulsePing({ env, store, send: async () => Promise.reject(new Error("telegram HTTP 500")), pulse: async () => hot(), site: "", nowMs: 1 });
    expect(fail.status).toBe("send-failed");
    expect(mem.size).toBe(0);
    expect((await runPulsePing({ env, store, send: async (m) => void sent.push(m), pulse: async () => hot(), site: "", nowMs: 2 })).status).toBe("sent");
    expect(sent).toHaveLength(1);
    expect(JSON.parse(mem.get("pulse:ping:v1")!)).toMatchObject({ lastAt: 2, armed: false });
    expect((await runPulsePing({ env, store, send: async (m) => void sent.push(m), pulse: async () => hot(), site: "", nowMs: 3 })).status).toBe("quiet");
    expect((await runPulsePing({ env, store, send: async (m) => void sent.push(m), pulse: async () => Promise.reject(new Error("x")), site: "" })).status).toBe("no-data");
    expect(sent).toHaveLength(1);
  });
});

describe("links and the server loader", () => {
  it("replay from the previous UTC hour to now (10-min floor); feed anchor", () => {
    const l = pulseLinks("ETH", Date.UTC(2026, 11, 4, 23, 17, 30));
    expect(l).toEqual({
      map: "/map/ETH",
      replay: "/map/ETH/replay/2026-12-04T22/2026-12-04T2310",
      card: "/map/ETH/replay/2026-12-04T22/2026-12-04T2310/opengraph-image",
      feed: "/map/ETH#latest-liquidations",
    });
  });

  it("every file missing (the live data branch before the release): no level, nothing thrown", async () => {
    const f404 = (async () => new Response("not found", { status: 404 })) as unknown as typeof fetch;
    const inp = await loadPulseInputs(NOW, f404, 1000);
    expect(inp.series).toBeNull();
    expect(inp.feed).toBeNull();
    const p = computePulse(inp);
    expect(p.level).toBeNull();
  });
});

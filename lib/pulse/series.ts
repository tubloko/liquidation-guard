// Liquidation series for the market pulse: `liquidations/series.json` on the data branch, written by
// scripts/liq-feed.ts next to the feed. The feed itself keeps at most 60 events per venue (about 2 h of Jupiter Perps
// on a calm day, measured 2026-12-10), too short for a 24 h total or a 7-day baseline. The series keeps 10-minute
// totals instead: count and USD size per scope (all venues; SOL, BTC, ETH as `touches()` assigns them), 8 days long,
// plus which venues the collector read for each bucket. Aggregates only: no wallet, account or signature; event ids
// (16 hex, the feed's own) are kept for 8 h only, to count each liquidation once when a scan window overlaps.
// Pure; tested in test/pulse.test.ts.
import { FEED_VENUES, KEEP_PER_VENUE, touches, type FeedEvent, type LiqFeed } from "../liqHistory/feed";
import type { LiqVenue } from "../liqHistory/types";

export const SERIES_FILE = "liquidations/series.json";
export const SERIES_VERSION = 1;
/** Bucket width, seconds. */
export const BUCKET_S = 600;
/** Buckets kept: 8 days (a 7-day baseline before the last 24 h needs 8). */
export const KEEP_BUCKETS = 8 * 144;
/** Event ids kept this long (the collector's scan gap is capped at 6 h). */
export const ID_KEEP_S = 8 * 3600;

export const PULSE_MARKETS = ["SOL", "BTC", "ETH"] as const;
export type PulseMarket = (typeof PULSE_MARKETS)[number];
export type Scope = "all" | PulseMarket;
export const SCOPES: readonly Scope[] = ["all", ...PULSE_MARKETS];

export interface LiqSeries {
  version: typeof SERIES_VERSION;
  generatedAt: string;
  bucketS: typeof BUCKET_S;
  /** Start of the first bucket (unix s, a multiple of BUCKET_S). */
  start: number;
  /** Per bucket: bitmask of the venues read for it (bit i = FEED_VENUES[i]); 0 = not read. */
  cov: number[];
  /** Per scope, per bucket: liquidations counted and their USD size (rounded). */
  n: Record<Scope, number[]>;
  usd: Record<Scope, number[]>;
  /** [event id, block time] of the last ID_KEEP_S. */
  recent: [string, number][];
}

/** A venue's read window of one collector run (unix s). */
export interface SeriesRun { venue: LiqVenue; from: number; to: number }

const fin = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const numArr = (a: unknown, len: number) => Array.isArray(a) && a.length === len && a.every((v) => fin(v) && v >= 0);

export function parseSeries(x: unknown): LiqSeries | null {
  const s = x as LiqSeries | null;
  if (!s || typeof s !== "object" || s.version !== SERIES_VERSION || s.bucketS !== BUCKET_S || typeof s.generatedAt !== "string") return null;
  if (!fin(s.start) || s.start % BUCKET_S !== 0 || !Array.isArray(s.cov) || s.cov.length > KEEP_BUCKETS + 1) return null;
  const len = s.cov.length;
  if (!numArr(s.cov, len) || !s.n || !s.usd) return null;
  for (const k of SCOPES) if (!numArr(s.n[k], len) || !numArr(s.usd[k], len)) return null;
  const recent = Array.isArray(s.recent) ? s.recent.filter((r) => Array.isArray(r) && typeof r[0] === "string" && /^[0-9a-f]{16}$/.test(r[0]) && fin(r[1])) : [];
  return {
    version: SERIES_VERSION,
    generatedAt: s.generatedAt,
    bucketS: BUCKET_S,
    start: s.start,
    cov: [...s.cov],
    n: Object.fromEntries(SCOPES.map((k) => [k, [...s.n[k]]])) as LiqSeries["n"],
    usd: Object.fromEntries(SCOPES.map((k) => [k, [...s.usd[k]]])) as LiqSeries["usd"],
    recent,
  };
}

const bucketOf = (t: number) => Math.floor(t / BUCKET_S) * BUCKET_S;
const venueBit = (v: LiqVenue) => {
  const i = FEED_VENUES.indexOf(v);
  return i < 0 ? 0 : 1 << i;
};

/** The scopes an event counts in: always "all", plus each pulse market it moves with. */
export const scopesOf = (e: Pick<FeedEvent, "market" | "side">): Scope[] => ["all", ...PULSE_MARKETS.filter((m) => touches(e as FeedEvent, m))];

/**
 * Adds one collector run to the series: new events (ids not seen in the last ID_KEEP_S) into their buckets, and the
 * buckets each venue read marked as covered. The window ends at `nowS`'s bucket and keeps KEEP_BUCKETS; older
 * buckets and events before it are dropped. `prev` null starts an empty series (see seedSeries for the first run).
 */
export function addToSeries(prev: LiqSeries | null, events: readonly FeedEvent[], runs: readonly SeriesRun[], nowS: number, generatedAt: string): LiqSeries {
  const hi = bucketOf(nowS);
  const lo = hi - (KEEP_BUCKETS - 1) * BUCKET_S;
  const at = new Map<number, { cov: number; n: Record<Scope, number>; usd: Record<Scope, number> }>();
  const slot = (b: number) => {
    let s = at.get(b);
    if (!s) at.set(b, (s = { cov: 0, n: { all: 0, SOL: 0, BTC: 0, ETH: 0 }, usd: { all: 0, SOL: 0, BTC: 0, ETH: 0 } }));
    return s;
  };
  if (prev) {
    prev.cov.forEach((c, i) => {
      const b = prev.start + i * BUCKET_S;
      if (b < lo || b > hi) return;
      const s = slot(b);
      s.cov = c;
      for (const k of SCOPES) (s.n[k] = prev.n[k][i]), (s.usd[k] = prev.usd[k][i]);
    });
  }
  for (const r of runs) {
    const bit = venueBit(r.venue);
    if (!bit || !(r.to >= r.from)) continue;
    for (let b = Math.max(lo, bucketOf(r.from)); b <= Math.min(hi, bucketOf(r.to)); b += BUCKET_S) slot(b).cov |= bit;
  }
  const seen = new Map<string, number>((prev?.recent ?? []).filter(([, t]) => t >= nowS - ID_KEEP_S));
  for (const e of events) {
    if (seen.has(e.id)) continue;
    seen.set(e.id, e.time);
    const b = bucketOf(e.time);
    if (b < lo || b > hi) continue;
    const s = slot(b);
    for (const k of scopesOf(e)) {
      s.n[k] += 1;
      s.usd[k] += Math.round(e.sizeUsd ?? 0);
    }
  }
  const keys = [...at.keys()];
  const first = keys.length ? Math.min(...keys) : hi;
  const len = (hi - first) / BUCKET_S + 1;
  const out: LiqSeries = {
    version: SERIES_VERSION,
    generatedAt,
    bucketS: BUCKET_S,
    start: first,
    cov: new Array(len).fill(0),
    n: Object.fromEntries(SCOPES.map((k) => [k, new Array(len).fill(0)])) as LiqSeries["n"],
    usd: Object.fromEntries(SCOPES.map((k) => [k, new Array(len).fill(0)])) as LiqSeries["usd"],
    recent: [...seen].filter(([, t]) => t >= nowS - ID_KEEP_S).sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0])),
  };
  for (const [b, s] of at) {
    const i = (b - first) / BUCKET_S;
    out.cov[i] = s.cov;
    for (const k of SCOPES) (out.n[k][i] = s.n[k]), (out.usd[k][i] = s.usd[k]);
  }
  return out;
}

/**
 * First run without a series file: start it from what the feed already holds (its events and its venues' runs). A
 * venue at the feed's cap has lost its older events, so its runs count as covered only from its oldest kept event on.
 */
export function seedSeries(feed: LiqFeed, nowS: number, generatedAt: string): LiqSeries {
  const runs: SeriesRun[] = [];
  for (const v of FEED_VENUES) {
    const evs = feed.events.filter((e) => e.venue === v);
    const from = evs.length >= KEEP_PER_VENUE ? Math.min(...evs.map((e) => e.time)) : -Infinity;
    for (const r of feed.venues[v]?.runs ?? []) if (r.to >= from) runs.push({ venue: v, from: Math.max(r.from, from), to: r.to });
  }
  return addToSeries(null, feed.events, runs, nowS, generatedAt);
}

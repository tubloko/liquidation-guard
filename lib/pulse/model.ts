// Market pulse: one level for the whole market (Calm / Active / Hot) and one line saying why, from data the collector
// already writes. Pure; tested in test/pulse.test.ts; thresholds and their evidence in docs/market-pulse.md.
//
// Inputs (all optional; a missing one only removes its part):
//   series  liquidations/series.json (lib/pulse/series.ts): 10-min liquidation totals, 8 days → the last 1 h and 24 h
//           and their 7-day baselines. After the release only (written by the collector on `main`).
//   feed    liquidations/recent.json (lib/liqHistory/feed.ts): used when there is no series; last 1 h / 24 h as a lower
//           bound where a venue hit its 60-event cap, no baseline.
//   rows    history/<M>-<day>.json (lib/data/history.ts): ~10-min marks → price move over 1 h and 24 h. Live today.
//   maps    map-<M>.json: the current map → the nearest of its biggest walls (lib/data/walls.ts).
// Hyperliquid is not in the feed (its API has no market-wide liquidation list), so not in the pulse either.
import type { HistoryRow } from "../data/history";
import type { MarketMap } from "@kroklabs/core/map/schema";
import { walls } from "../data/walls";
import { FEED_VENUES, KEEP_PER_VENUE, touches, type LiqFeed } from "../liqHistory/feed";
import { pctSigned, usdShort } from "./text";
import { BUCKET_S, PULSE_MARKETS, type LiqSeries, type PulseMarket, type Scope } from "./series";

export { pctSigned, usdShort };
export const PULSE_VERSION = 1;
export type PulseLevel = "calm" | "active" | "hot";
export const LEVEL_RANK: Record<PulseLevel, number> = { calm: 0, active: 1, hot: 2 };
export const LEVEL_NAME: Record<PulseLevel, string> = { calm: "Calm", active: "Active", hot: "Hot" };

/**
 * Thresholds (docs/market-pulse.md has the evidence):
 * - Liquidations in the last hour, USD size: Hot at ≥ hotX × the baseline and ≥ the scope's hot floor; Active at
 *   ≥ activeX × baseline and ≥ the active floor. Without a baseline (no series yet, or < minBaseHours of history) the
 *   floors × noBaseX are the absolute lines.
 * - Price, any of SOL / BTC / ETH: Hot at a 1 h move ≥ 5%; Active at ≥ 2.5% in 1 h or ≥ 10% in 24 h.
 * The level is the higher of the two parts.
 */
export const PULSE_T = {
  hotX: 3,
  activeX: 2,
  /** [hot, active] floors, USD liquidated per hour. */
  floor: { all: [2_000_000, 1_000_000], SOL: [1_500_000, 750_000], BTC: [1_500_000, 750_000], ETH: [500_000, 250_000] } as Record<Scope, [number, number]>,
  noBaseX: 1.5,
  move1hHot: 0.05,
  move1hActive: 0.025,
  move24hActive: 0.1,
  /** Hourly blocks needed for a baseline (one day). */
  minBaseHours: 24,
  /** Days of covered buckets needed for the 24 h baseline. */
  minBaseDays: 2,
  /** Liquidation data older than this is not used for "last hour" (the collector runs every ~10 min, sometimes late). */
  liqStaleS: 45 * 60,
  /** The newest price row may be this old. */
  rowStaleMs: 40 * 60_000,
  /** A past price row is matched within this. */
  rowMatchMs: 20 * 60_000,
  /** The current map may be this old for its walls. */
  mapStaleMs: 3 * 3_600_000,
} as const;

export interface LiqWindow {
  count: number;
  usd: number;
  /** A venue was not read for part of the window, or lost events to the feed's cap: a lower bound. */
  partial: boolean;
}
export interface Wall { side: "long" | "short"; price: number; usd: number; dist: number }
export interface MarketPulse {
  symbol: PulseMarket;
  level: PulseLevel | null;
  mark: number | null;
  move1h: number | null;
  move24h: number | null;
  liq1h: LiqWindow | null;
  liq24h: LiqWindow | null;
  base1h: number | null;
  ratio1h: number | null;
  wall: Wall | null;
}
export interface Pulse {
  version: typeof PULSE_VERSION;
  asOf: string;
  level: PulseLevel | null;
  reason: string;
  /** The market the reason and the links point at. */
  lead: PulseMarket;
  liq: {
    source: "series" | "feed" | null;
    /** End of the newest liquidation data read. */
    dataAt: string | null;
    h1: LiqWindow | null;
    h24: LiqWindow | null;
    base1h: number | null;
    ratio1h: number | null;
    base24h: number | null;
    ratio24h: number | null;
  };
  markets: MarketPulse[];
  /** The level (and reason) come from a reading before the newest (see HOLD_READINGS). */
  held?: boolean;
}

export interface PulseInput {
  nowMs: number;
  series?: LiqSeries | null;
  feed?: LiqFeed | null;
  rows?: Partial<Record<PulseMarket, readonly HistoryRow[] | null>>;
  maps?: Partial<Record<PulseMarket, MarketMap | null>>;
}

// ---- liquidations ---------------------------------------------------------------------------------------------------

export const median = (xs: readonly number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

interface ScopeLiq { h1: LiqWindow | null; h24: LiqWindow | null; base1h: number | null; base24h: number | null }
interface LiqRead { source: "series" | "feed" | null; dataEndS: number | null; scope: Record<Scope, ScopeLiq> }
const NO_SCOPE: ScopeLiq = { h1: null, h24: null, base1h: null, base24h: null };
const noLiq = (dataEndS: number | null = null, source: LiqRead["source"] = null): LiqRead => ({
  source,
  dataEndS,
  scope: { all: NO_SCOPE, SOL: NO_SCOPE, BTC: NO_SCOPE, ETH: NO_SCOPE },
});

/**
 * From the series. Windows end at the newest bucket any venue was read for. Baselines: 1 h = median of the hourly
 * blocks (6 fully read buckets) of the 7 days before the last hour; 24 h = mean of the read buckets of the 7 days
 * before the last 24 h, × 144.
 */
export function liqFromSeries(s: LiqSeries, nowS: number, back = 0): LiqRead {
  let end = s.cov.length - 1;
  while (end >= 0 && !s.cov[end]) end--;
  if (end < 0) return noLiq(null, "series");
  if (nowS - (s.start + (end + 1) * BUCKET_S) > PULSE_T.liqStaleS) return noLiq(s.start + (end + 1) * BUCKET_S, "series");
  end -= back; // the reading `back` steps (10 min each) before the newest
  if (end < 0) return noLiq(null, "series");
  const dataEndS = s.start + (end + 1) * BUCKET_S;
  const per = 3600 / BUCKET_S; // 6
  const win = (k: Scope, from: number, to: number): LiqWindow => {
    let count = 0, usd = 0, read = 0;
    for (let i = Math.max(0, from); i <= to; i++) {
      count += s.n[k][i];
      usd += s.usd[k][i];
      if (s.cov[i]) read++;
    }
    const want = to - from + 1;
    return { count, usd, partial: from < 0 || read < want * (want > per ? 0.9 : 1) };
  };
  const scope = {} as Record<Scope, ScopeLiq>;
  for (const k of ["all", ...PULSE_MARKETS] as Scope[]) {
    const blocks: number[] = [];
    for (let b = end - per; b - per + 1 >= 0 && blocks.length < 7 * 24; b -= per) {
      let ok = true, usd = 0;
      for (let i = b - per + 1; i <= b; i++) {
        if (!s.cov[i]) ok = false;
        usd += s.usd[k][i];
      }
      if (ok) blocks.push(usd);
    }
    let read = 0, sum = 0;
    for (let i = end - 24 * per; i > end - 24 * per - 7 * 24 * per && i >= 0; i--) if (s.cov[i]) (read++, (sum += s.usd[k][i]));
    scope[k] = {
      h1: win(k, end - per + 1, end),
      h24: win(k, end - 24 * per + 1, end),
      base1h: blocks.length >= PULSE_T.minBaseHours ? median(blocks) : null,
      base24h: read >= PULSE_T.minBaseDays * 24 * per ? (sum / read) * 24 * per : null,
    };
  }
  return { source: "series", dataEndS, scope };
}

/** From the feed alone (no series yet): totals of the last 1 h / 24 h, no baseline. */
export function liqFromFeed(f: LiqFeed, nowS: number, back = 0): LiqRead {
  const ends = FEED_VENUES.map((v) => f.venues[v]?.scannedTo ?? 0).filter((x) => x > 0);
  if (!ends.length) return noLiq(null, "feed");
  const newest = Math.max(...ends);
  if (nowS - newest > PULSE_T.liqStaleS) return noLiq(newest, "feed");
  const dataEndS = newest - back * BUCKET_S;
  // A venue is complete back to `since` when it has runs reaching back there and kept every event since.
  const completeSince = (since: number) =>
    FEED_VENUES.every((v) => {
      const runs = f.venues[v]?.runs ?? [];
      if (!runs.some((r) => r.from <= since + BUCKET_S)) return false;
      const evs = f.events.filter((e) => e.venue === v);
      return evs.length < KEEP_PER_VENUE || Math.min(...evs.map((e) => e.time)) <= since;
    });
  const win = (since: number, m: Scope): LiqWindow => {
    let count = 0, usd = 0;
    for (const e of f.events) if (e.time > since && e.time <= dataEndS && (m === "all" || touches(e, m))) (count++, (usd += e.sizeUsd ?? 0));
    return { count, usd: Math.round(usd), partial: !completeSince(since) };
  };
  const scope = {} as Record<Scope, ScopeLiq>;
  for (const k of ["all", ...PULSE_MARKETS] as Scope[]) scope[k] = { h1: win(dataEndS - 3600, k), h24: win(dataEndS - 86400, k), base1h: null, base24h: null };
  return { source: "feed", dataEndS, scope };
}

// ---- price, walls -------------------------------------------------------------------------------------------------

function rowNear(rows: readonly HistoryRow[], t: number, maxMs: number): HistoryRow | null {
  let best: HistoryRow | null = null, d = Infinity;
  for (const r of rows) {
    const dd = Math.abs(Date.parse(r.t) - t);
    if (dd < d) (d = dd), (best = r);
  }
  return d <= maxMs ? best : null;
}

/** Mark now and its move over 1 h and 24 h, from the ~10-min rows. */
export function priceMoves(rows: readonly HistoryRow[] | null | undefined, nowMs: number, back = 0): { mark: number | null; move1h: number | null; move24h: number | null } {
  const none = { mark: null, move1h: null, move24h: null };
  const sorted = (rows ?? []).filter((r) => Date.parse(r.t) <= nowMs).sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
  if (!sorted.length || nowMs - Date.parse(sorted[sorted.length - 1].t) > PULSE_T.rowStaleMs) return none;
  const last = sorted[sorted.length - 1 - back]; // the reading `back` rows (~10 min each) before the newest
  if (!last) return none;
  const lt = Date.parse(last.t);
  const h1 = rowNear(sorted, lt - 3_600_000, PULSE_T.rowMatchMs);
  const h24 = rowNear(sorted, lt - 86_400_000, 2 * PULSE_T.rowMatchMs);
  return { mark: last.mark, move1h: h1 ? last.mark / h1.mark - 1 : null, move24h: h24 ? last.mark / h24.mark - 1 : null };
}

/** The nearest of the map's five biggest walls (longs below the mark, shorts above). */
export function nearestWall(map: MarketMap | null | undefined, nowMs: number, mark?: number | null): Wall | null {
  if (!map || nowMs - Date.parse(map.generatedAt) > PULSE_T.mapStaleMs) return null;
  const m = mark && mark > 0 ? mark : map.mark;
  const w = walls(map, m, 5).filter((x) => (x.side === "long" ? x.dist < 0 : x.dist > 0));
  if (!w.length) return null;
  const n = w.reduce((a, b) => (Math.abs(b.dist) < Math.abs(a.dist) ? b : a));
  return { side: n.side, price: n.price, usd: Math.round(n.usd), dist: n.dist };
}

// ---- levels -------------------------------------------------------------------------------------------------------

/** The [hot, active] lines, USD liquidated per hour, for a scope and its baseline (null = none yet). */
export function liqLines(base: number | null | undefined, scope: Scope): [number, number] {
  const [hf, af] = PULSE_T.floor[scope];
  if (base === null || base === undefined) return [hf * PULSE_T.noBaseX, af * PULSE_T.noBaseX];
  return [Math.max(hf, PULSE_T.hotX * base), Math.max(af, PULSE_T.activeX * base)];
}

export function liqLevel(usd: number | null | undefined, base: number | null | undefined, scope: Scope): PulseLevel | null {
  if (usd === null || usd === undefined || !Number.isFinite(usd)) return null;
  const [hot, active] = liqLines(base, scope);
  return usd >= hot ? "hot" : usd >= active ? "active" : "calm";
}

/** How far past the Hot line the pulse is (1 = at the line): the larger of liquidations / their hot line and the
 *  biggest 1 h move / 5%. Used by the owner ping to tell a bigger wave from the one it already reported. */
export function severity(p: Pick<Pulse, "liq" | "markets">): number {
  const liq = p.liq.h1 ? p.liq.h1.usd / liqLines(p.liq.base1h, "all")[0] : 0;
  const move = Math.max(0, ...p.markets.map((m) => Math.abs(m.move1h ?? 0) / PULSE_T.move1hHot));
  return Math.max(liq, move);
}

export function priceLevel(move1h: number | null, move24h: number | null): PulseLevel | null {
  if (move1h === null && move24h === null) return null;
  const a1 = Math.abs(move1h ?? 0), a24 = Math.abs(move24h ?? 0);
  if (a1 >= PULSE_T.move1hHot) return "hot";
  return a1 >= PULSE_T.move1hActive || a24 >= PULSE_T.move24hActive ? "active" : "calm";
}

export function maxLevel(...ls: (PulseLevel | null)[]): PulseLevel | null {
  let out: PulseLevel | null = null;
  for (const l of ls) if (l && (!out || LEVEL_RANK[l] > LEVEL_RANK[out])) out = l;
  return out;
}

const ratio = (v: number | null | undefined, base: number | null | undefined) => (v !== null && v !== undefined && base && base > 0 ? v / base : null);

// ---- text ---------------------------------------------------------------------------------------------------------

/** One line: "$4.2M liquidated in 1 h · 5× usual · SOL −6.1% in 1 h". */
export function reasonLine(p: Pick<Pulse, "liq" | "markets" | "lead">): string {
  const parts: string[] = [];
  const h1 = p.liq.h1;
  if (h1) {
    parts.push(`${h1.partial ? "≥ " : ""}${usdShort(h1.usd)} liquidated in 1 h`);
    if (p.liq.ratio1h !== null && p.liq.ratio1h >= 1.5) parts.push(`${p.liq.ratio1h >= 10 ? Math.round(p.liq.ratio1h) : Math.round(p.liq.ratio1h * 10) / 10}× usual`);
  }
  const m = p.markets.find((x) => x.symbol === p.lead);
  if (m) {
    const use24 = m.move1h === null || (m.move24h !== null && Math.abs(m.move24h) >= PULSE_T.move24hActive && Math.abs(m.move1h) < PULSE_T.move1hActive);
    if (use24 && m.move24h !== null) parts.push(`${m.symbol} ${pctSigned(m.move24h)} in 24 h`);
    else if (m.move1h !== null) parts.push(`${m.symbol} ${pctSigned(m.move1h)} in 1 h`);
  }
  return parts.join(" · ");
}

// ---- the pulse ----------------------------------------------------------------------------------------------------

function rawPulse(inp: PulseInput, back: number): Pulse {
  const nowS = Math.floor(inp.nowMs / 1000);
  const liq = inp.series ? liqFromSeries(inp.series, nowS, back) : inp.feed ? liqFromFeed(inp.feed, nowS, back) : noLiq();
  const markets: MarketPulse[] = PULSE_MARKETS.map((symbol) => {
    const pm = priceMoves(inp.rows?.[symbol], inp.nowMs, back);
    const l = liq.scope[symbol];
    return {
      symbol,
      level: maxLevel(liqLevel(l.h1?.usd, l.base1h, symbol), priceLevel(pm.move1h, pm.move24h)),
      ...pm,
      liq1h: l.h1,
      liq24h: l.h24,
      base1h: l.base1h,
      ratio1h: ratio(l.h1?.usd, l.base1h),
      wall: nearestWall(inp.maps?.[symbol], inp.nowMs, pm.mark),
    };
  });
  const all = liq.scope.all;
  const level = maxLevel(liqLevel(all.h1?.usd, all.base1h, "all"), ...markets.map((m) => priceLevel(m.move1h, m.move24h)));
  // Lead: the hottest market; ties go to more liquidated in 1 h, then the bigger 1 h move; SOL when nothing is known.
  const lead = [...markets].sort(
    (a, b) =>
      (b.level ? LEVEL_RANK[b.level] : -1) - (a.level ? LEVEL_RANK[a.level] : -1) ||
      (b.liq1h?.usd ?? 0) - (a.liq1h?.usd ?? 0) ||
      Math.abs(b.move1h ?? 0) - Math.abs(a.move1h ?? 0),
  )[0];
  const out: Pulse = {
    version: PULSE_VERSION,
    asOf: new Date(inp.nowMs).toISOString(),
    level,
    reason: "",
    lead: lead && (lead.level || lead.liq1h || lead.move1h !== null) ? lead.symbol : "SOL",
    liq: {
      source: liq.source,
      dataAt: liq.dataEndS ? new Date(liq.dataEndS * 1000).toISOString() : null,
      h1: all.h1,
      h24: all.h24,
      base1h: all.base1h,
      ratio1h: ratio(all.h1?.usd, all.base1h),
      base24h: all.base24h,
      ratio24h: ratio(all.h24?.usd, all.base24h),
    },
    markets,
  };
  out.reason = reasonLine(out);
  return out;
}

/** Readings a level is held for (the newest and the two before it, ~10 min apart): a one-reading blip shows for ~30 min
 *  instead of flipping the chip at every collector run. */
export const HOLD_READINGS = 3;

/**
 * The pulse now. The level is the highest of the last HOLD_READINGS readings; when an earlier reading set it, the
 * reason line is that reading's (it says why the level is what it is) and `held` is set.
 */
export function computePulse(inp: PulseInput): Pulse {
  const now = rawPulse(inp, 0);
  let out = now;
  for (let back = 1; back < HOLD_READINGS; back++) {
    const p = rawPulse(inp, back);
    if (p.level && (!out.level || LEVEL_RANK[p.level] > LEVEL_RANK[out.level])) out = p;
  }
  if (out === now) return now;
  return { ...now, level: out.level, reason: out.reason, lead: out.lead, held: true };
}

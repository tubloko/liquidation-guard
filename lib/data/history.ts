// Map history on the collector's `data` branch (written by scripts/snapshot.ts; read by /map history and its link
// cards). Pure: parsing, the collector's append rules and the time lookups; tested in test/mapHistory.test.ts.
//
// Files (all under `history/`, UTC days):
//   <MARKET>-<YYYY-MM-DD>.json       since 2026-12-01: one row per snapshot (~10 min): time, slot, mark, long/short
//                                    totals. No buckets. Drives the price path of a replay and the open-interest change.
//   maps/<MARKET>-<YYYY-MM-DD>.json  since this change (2026-12-09, after release; earlier days by
//                                    scripts/history-backfill.ts from the branch's own commits): the full bucket map,
//                                    one per UTC hour (the first snapshot of the hour), as written to map-<MARKET>.json.
//   days.json                        which days exist per market and kind, so a reader needs no directory listing.
// Aggregates only, like every other file on the branch: no wallet or position address.
import { isMarketMap, type MarketMap, type SideTotal } from "@kroklabs/core/map/schema";

export const HISTORY_SCHEMA = 1;
/** First day of the row history (history/<M>-2026-12-01.json is the first file). */
export const HISTORY_START = "2026-12-01";

export interface HistoryRow { t: string; mark: number; long: SideTotal; short: SideTotal }
export interface MapDay { schema: typeof HISTORY_SCHEMA; market: string; day: string; maps: MarketMap[] }
export interface HistoryIndex {
  schema: typeof HISTORY_SCHEMA;
  generatedAt: string;
  markets: Record<string, { rows: string[]; maps: string[] }>;
}
export type HistoryKind = "rows" | "maps";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const side = (s: any): SideTotal | null =>
  s && fin(s.usd) && fin(s.n) ? { usd: s.usd, n: s.n, collateralUsd: fin(s.collateralUsd) ? s.collateralUsd : 0 } : null;

export const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const isDay = (d: unknown): d is string => typeof d === "string" && DAY_RE.test(d) && Number.isFinite(Date.parse(`${d}T00:00:00Z`));

/** UTC days touched by [fromMs, toMs], oldest first (at most `max`, the newest kept). */
export function daysBetween(fromMs: number, toMs: number, max = 10): string[] {
  if (!(Number.isFinite(fromMs) && Number.isFinite(toMs)) || toMs < fromMs) return [];
  const out: string[] = [];
  for (let d = Date.parse(`${utcDay(fromMs)}T00:00:00Z`); d <= toMs; d += 86_400_000) out.push(utcDay(d));
  return out.slice(-max);
}

/** The row file: bad rows are dropped (never the whole day), the rest sorted by time. Null when not an array. */
export function parseRows(x: unknown): HistoryRow[] | null {
  if (!Array.isArray(x)) return null;
  const out: HistoryRow[] = [];
  for (const r of x) {
    const long = side(r?.long), short = side(r?.short);
    if (!r || typeof r.t !== "string" || !Number.isFinite(Date.parse(r.t)) || !(fin(r.mark) && r.mark > 0) || !long || !short) continue;
    out.push({ t: r.t, mark: r.mark, long, short });
  }
  return out.sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
}

/** Every bucket a finite number (the chart and the sums trust them). */
const cleanMap = (m: unknown): m is MarketMap =>
  isMarketMap(m) && Number.isFinite(Date.parse(m.generatedAt)) && m.mark > 0 &&
  m.buckets.every((b) => Array.isArray(b) && b.length === 5 && b.every(fin));

/** The hourly map file: entries that fail the map check are dropped, the rest sorted by time. */
export function parseMapDay(x: unknown): MapDay | null {
  const d = x as Partial<MapDay> | null;
  if (!d || d.schema !== HISTORY_SCHEMA || typeof d.market !== "string" || !isDay(d.day) || !Array.isArray(d.maps)) return null;
  const maps = d.maps.filter(cleanMap).sort((a, b) => Date.parse(a.generatedAt) - Date.parse(b.generatedAt));
  return { schema: HISTORY_SCHEMA, market: d.market, day: d.day, maps };
}

export function parseHistoryIndex(x: unknown): HistoryIndex | null {
  const d = x as Partial<HistoryIndex> | null;
  if (!d || d.schema !== HISTORY_SCHEMA || !d.markets || typeof d.markets !== "object") return null;
  const markets: HistoryIndex["markets"] = {};
  for (const [k, v] of Object.entries(d.markets)) {
    const days = (a: unknown) => (Array.isArray(a) ? [...new Set(a.filter(isDay))].sort() : []);
    markets[k] = { rows: days((v as any)?.rows), maps: days((v as any)?.maps) };
  }
  return { schema: HISTORY_SCHEMA, generatedAt: typeof d.generatedAt === "string" ? d.generatedAt : "", markets };
}

// ---- collector side (scripts/snapshot.ts, scripts/history-backfill.ts) ------------------------------------------------

/**
 * Adds `map` to its day's hourly file unless that UTC hour already has one (the first snapshot of the hour stays).
 * Returns the new document, or null when nothing changed. A file of another day or market is never mixed in.
 */
export function addHourlyMap(prev: unknown, map: MarketMap): MapDay | null {
  const day = map.generatedAt.slice(0, 10);
  const hour = map.generatedAt.slice(0, 13);
  const doc = parseMapDay(prev);
  const maps = doc && doc.day === day && doc.market === map.market ? doc.maps : [];
  if (maps.some((m) => m.generatedAt.slice(0, 13) === hour)) return null;
  return { schema: HISTORY_SCHEMA, market: map.market, day, maps: [...maps, map].sort((a, b) => Date.parse(a.generatedAt) - Date.parse(b.generatedAt)) };
}

/** Records that `market` has a `kind` file for `day`. */
export function addIndexDay(prev: unknown, market: string, kind: HistoryKind, day: string, generatedAt: string): HistoryIndex {
  const idx = parseHistoryIndex(prev) ?? { schema: HISTORY_SCHEMA, generatedAt: "", markets: {} };
  const m = idx.markets[market] ?? { rows: [], maps: [] };
  if (!m[kind].includes(day)) m[kind] = [...m[kind], day].sort();
  idx.markets[market] = m;
  idx.generatedAt = generatedAt;
  return idx;
}

// ---- reader side ------------------------------------------------------------------------------------------------------

/** A neighbouring hour's map further than this from the asked time is not used for it. */
export const MAP_MATCH_MS = 75 * 60_000;

/**
 * The stored map for time `t`: the map of t's UTC hour (there is at most one), else the latest one before t, else the
 * first one after it, both within MAP_MATCH_MS.
 */
export function mapAt(maps: readonly MarketMap[], t: number): MarketMap | null {
  const hour = new Date(t).toISOString().slice(0, 13);
  const same = maps.find((m) => m.generatedAt.slice(0, 13) === hour);
  if (same) return same;
  let before: MarketMap | null = null, after: MarketMap | null = null;
  for (const m of maps) {
    const mt = Date.parse(m.generatedAt);
    if (mt <= t) before = m;
    else if (!after) after = m;
  }
  if (before && t - Date.parse(before.generatedAt) <= MAP_MATCH_MS) return before;
  return after && Date.parse(after.generatedAt) - t <= MAP_MATCH_MS ? after : null;
}

/** Start of the UTC hour of `t`. */
export const hourFloor = (t: number) => Math.floor(t / 3_600_000) * 3_600_000;

export interface PathPoint { t: number; mark: number }

/** Price path from the rows, [from, to] inclusive, oldest first. */
export function pricePath(rows: readonly HistoryRow[], from: number, to: number): PathPoint[] {
  return rows.map((r) => ({ t: Date.parse(r.t), mark: r.mark })).filter((p) => p.t >= from && p.t <= to).sort((a, b) => a.t - b.t);
}

/** The row closest to `t` (open interest at that time), within `maxMs`. */
export function rowAt(rows: readonly HistoryRow[], t: number, maxMs = 30 * 60_000): HistoryRow | null {
  let best: HistoryRow | null = null, d = Infinity;
  for (const r of rows) {
    const dd = Math.abs(Date.parse(r.t) - t);
    if (dd < d) (d = dd), (best = r);
  }
  return d <= maxMs ? best : null;
}

export interface BigMove { from: number; to: number; fromMark: number; toMark: number; pct: number }

/**
 * The largest move in the rows: peak to later trough (a drop) or trough to later peak (a rise), the two ends at most
 * `windowMs` apart. Null when no move reaches `minPct` (absolute). Used for the replay preset ("Dec 4 drop").
 */
export function biggestMove(rows: readonly HistoryRow[], windowMs = 24 * 3_600_000, minPct = 0.05): BigMove | null {
  const p = rows.map((r) => ({ t: Date.parse(r.t), mark: r.mark })).sort((a, b) => a.t - b.t);
  let best: BigMove | null = null;
  for (let i = 0; i < p.length; i++) {
    for (let j = i + 1; j < p.length && p[j].t - p[i].t <= windowMs; j++) {
      const pct = p[j].mark / p[i].mark - 1;
      if (Math.abs(pct) >= minPct && (!best || Math.abs(pct) > Math.abs(best.pct))) best = { from: p[i].t, to: p[j].t, fromMark: p[i].mark, toMark: p[j].mark, pct };
    }
  }
  return best;
}

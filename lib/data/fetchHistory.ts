// Map history reads (browser and server): the collector's `data` branch under NEXT_PUBLIC_DATA_BASE_URL (the public
// data repo after the release; lib/data/fetchMap.ts). Nothing is bundled with the deployment. Past days never change,
// so they are kept for the page's life; today's files for 5 minutes. A missing file (404) reads as null.
import { DATA_BASE_URL } from "./fetchMap";
import { daysBetween, mapAt, parseHistoryIndex, parseMapDay, parseRows, utcDay, type HistoryIndex, type HistoryRow, type MapDay } from "./history";
import type { MarketMap } from "@kroklabs/core/map/schema";

type Fetch = typeof fetch;
const TODAY_TTL_MS = 5 * 60_000;
/** Oldest file dropped first (a server instance serving link cards for many days stays bounded). */
const MAX_ENTRIES = 40;
const cache = new Map<string, { at: number; p: Promise<unknown> }>();

async function getJson(url: string, fetchImpl: Fetch, timeoutMs: number): Promise<unknown> {
  const r = await fetchImpl(url, { cache: "no-store", signal: AbortSignal.timeout(timeoutMs) });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

function cached(file: string, day: string | null, fetchImpl: Fetch, timeoutMs: number): Promise<unknown> {
  const now = Date.now();
  const hit = cache.get(file);
  const past = day !== null && day < utcDay(now);
  if (hit && (past || now - hit.at < TODAY_TTL_MS)) return hit.p;
  const p = getJson(`${DATA_BASE_URL}/${file}`, fetchImpl, timeoutMs);
  cache.delete(file);
  if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value!);
  cache.set(file, { at: now, p });
  p.catch(() => cache.delete(file)); // errors are retried on the next call
  return p;
}

export interface HistoryReader {
  index(): Promise<HistoryIndex | null>;
  rows(symbol: string, day: string): Promise<HistoryRow[] | null>;
  maps(symbol: string, day: string): Promise<MapDay | null>;
}

export function historyReader(fetchImpl: Fetch = fetch, timeoutMs = 8000): HistoryReader {
  return {
    index: () => cached("history/days.json", null, fetchImpl, timeoutMs).then(parseHistoryIndex).catch(() => null),
    rows: (s, d) => cached(`history/${s}-${d}.json`, d, fetchImpl, timeoutMs).then(parseRows),
    maps: (s, d) => cached(`history/maps/${s}-${d}.json`, d, fetchImpl, timeoutMs).then(parseMapDay),
  };
}

/** Rows of several days, concatenated in time order; days that fail or are missing are skipped. */
export async function rowsFor(r: HistoryReader, symbol: string, days: readonly string[]): Promise<HistoryRow[]> {
  const parts = await Promise.all(days.map((d) => r.rows(symbol, d).catch(() => null)));
  return parts.flatMap((p) => p ?? []);
}

/** The stored map for `t` (that day's file, and the day before for a time just after midnight). */
export async function loadMapAt(r: HistoryReader, symbol: string, t: number): Promise<MarketMap | null> {
  for (const day of daysBetween(t - 3_600_000, t).reverse()) {
    const doc = await r.maps(symbol, day).catch(() => null);
    const m = doc ? mapAt(doc.maps, t) : null;
    if (m) return m;
  }
  return null;
}

/** Everything a replay needs: the start map (the one for `from`) and the rows from it to `to`. */
export async function loadReplay(r: HistoryReader, symbol: string, from: number, to: number): Promise<{ map: MarketMap; rows: HistoryRow[] } | null> {
  const map = await loadMapAt(r, symbol, from);
  if (!map) return null;
  const rows = await rowsFor(r, symbol, daysBetween(Date.parse(map.generatedAt), to));
  return { map, rows };
}

/** Tests only. */
export function clearHistoryCache(): void {
  cache.clear();
}

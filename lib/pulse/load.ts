// Server side: reads the pulse's inputs from the collector's data branch (NEXT_PUBLIC_DATA_BASE_URL) and computes it.
// Every read fails soft (a missing file only removes its part of the pulse). Used by GET /api/pulse and the owner
// ping in the alerts worker. About 11 small reads per computation; the route is CDN-cached, so viewers add none.
import { DATA_BASE_URL } from "../data/fetchMap";
import { daysBetween } from "../data/history";
import { historyReader, rowsFor } from "../data/fetchHistory";
import { loadLiqFeed, loadMarketMap } from "../og/snapshot";
import { computePulse, type Pulse, type PulseInput } from "./model";
import { parseSeries, PULSE_MARKETS, SERIES_FILE, type PulseMarket } from "./series";

type Fetch = typeof fetch;

async function getJson(url: string, fetchImpl: Fetch, timeoutMs: number): Promise<unknown> {
  const r = await fetchImpl(url, { cache: "no-store", signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

export async function loadPulseInputs(nowMs: number, fetchImpl: Fetch = fetch, timeoutMs = 6000): Promise<PulseInput> {
  const reader = historyReader(fetchImpl, timeoutMs);
  const days = daysBetween(nowMs - 25 * 3_600_000, nowMs);
  const soft = <T>(p: Promise<T>) => p.catch(() => null);
  const [series, feed, rows, maps] = await Promise.all([
    soft(getJson(`${DATA_BASE_URL}/${SERIES_FILE}`, fetchImpl, timeoutMs).then(parseSeries)),
    soft(loadLiqFeed(fetchImpl)),
    Promise.all(PULSE_MARKETS.map((m) => soft(rowsFor(reader, m, days)))),
    Promise.all(PULSE_MARKETS.map((m) => soft(loadMarketMap(m, fetchImpl)))),
  ]);
  const by = <T>(xs: T[]) => Object.fromEntries(PULSE_MARKETS.map((m, i) => [m, xs[i]])) as Record<PulseMarket, T>;
  return { nowMs, series, feed, rows: by(rows), maps: by(maps) };
}

export const loadPulse = async (nowMs = Date.now(), fetchImpl: Fetch = fetch): Promise<Pulse> => computePulse(await loadPulseInputs(nowMs, fetchImpl));

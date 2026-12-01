// Reads the collector's snapshot: the `data` branch on GitHub (raw, CORS *) first, the copy bundled with the
// deployment (/data/*.json) as fallback. Uses whichever is newer.
import { isMapIndex, isMarketMap, type MapIndex, type MarketMap } from "./mapSchema";

export const DATA_BASE_URL = (
  process.env.NEXT_PUBLIC_DATA_BASE_URL || "https://raw.githubusercontent.com/tubloko/liquidation-guard/data"
).replace(/\/$/, "");
const BUNDLED = "/data";

export type Origin = "live" | "bundled";

async function getJson(url: string, signal?: AbortSignal): Promise<unknown> {
  const r = await fetch(url, { signal, cache: "no-store" });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

async function newest<T extends { generatedAt: string }>(
  file: string,
  guard: (x: unknown) => x is T,
  signal?: AbortSignal,
): Promise<T & { origin: Origin }> {
  const [remote, local] = await Promise.allSettled([
    getJson(`${DATA_BASE_URL}/${file}`, signal),
    getJson(`${BUNDLED}/${file}`, signal),
  ]);
  const r = remote.status === "fulfilled" && guard(remote.value) ? remote.value : null;
  const l = local.status === "fulfilled" && guard(local.value) ? local.value : null;
  if (!r && !l) throw new Error(`snapshot ${file} unavailable`);
  if (r && (!l || r.generatedAt >= l.generatedAt)) return { ...r, origin: "live" };
  return { ...(l as T), origin: "bundled" };
}

export const fetchMarketMap = (symbol: string, signal?: AbortSignal) =>
  newest<MarketMap>(`map-${symbol}.json`, isMarketMap, signal);
export const fetchMapIndex = (signal?: AbortSignal) => newest<MapIndex>("index.json", isMapIndex, signal);

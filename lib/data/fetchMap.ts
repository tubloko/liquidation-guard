// Reads the collector's snapshot: NEXT_PUBLIC_DATA_BASE_URL (default: this repo's `data` branch on
// raw.githubusercontent.com; at the release the public data repo's `data` branch, ops/kroklabs-data/) first, the copy
// bundled with the deployment (/data/*.json) as fallback. Uses whichever is newer. Any base URL that serves the same
// files with CORS works (a Blob store too); the CSP lists its origin (next.config.mjs).
import { isMapIndex, isMarketMap, type MapIndex, type MarketMap } from "@kroklabs/core/map/schema";
import { parseLendingMap, type LendingMap } from "./lendingSchema";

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

/** A guard (x is T) or a parser that returns the cleaned value or null (the lending file: lendingSchema.parseLendingMap). */
type Reader<T> = ((x: unknown) => x is T) | ((x: unknown) => T | null);
export function readWith<T>(read: Reader<T>, x: unknown): T | null {
  const r = (read as (x: unknown) => unknown)(x);
  return r === true ? (x as T) : r && typeof r === "object" ? (r as T) : null;
}

async function newest<T extends { generatedAt: string }>(
  file: string,
  read: Reader<T>,
  signal?: AbortSignal,
): Promise<T & { origin: Origin }> {
  const [remote, local] = await Promise.allSettled([
    getJson(`${DATA_BASE_URL}/${file}`, signal),
    getJson(`${BUNDLED}/${file}`, signal),
  ]);
  const r = remote.status === "fulfilled" ? readWith(read, remote.value) : null;
  const l = local.status === "fulfilled" ? readWith(read, local.value) : null;
  if (!r && !l) throw new Error(`snapshot ${file} unavailable`);
  if (r && (!l || r.generatedAt >= l.generatedAt)) return { ...r, origin: "live" };
  return { ...(l as T), origin: "bundled" };
}

export const fetchMarketMap = (symbol: string, signal?: AbortSignal) =>
  newest<MarketMap>(`map-${symbol}.json`, isMarketMap, signal);
export const fetchMapIndex = (signal?: AbortSignal) => newest<MapIndex>("index.json", isMapIndex, signal);
/** Lending liquidation levels (scripts/lending-snapshot.ts; SOL only for now), deep-checked: bad parts are dropped. */
export const fetchLendingMap = (symbol: string, signal?: AbortSignal) =>
  newest<LendingMap>(`lending-${symbol}.json`, parseLendingMap, signal);

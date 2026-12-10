// Server-side snapshot read for the link-card image: the collector's `data` branch first, the copy bundled with the
// deployment as the fallback; the newer valid one wins (same rule as lib/data/fetchMap.ts in the browser).
import { DATA_BASE_URL, readWith } from "../data/fetchMap";
import { isMarketMap, type MarketMap } from "@kroklabs/core/map/schema";
import { oldestPartAt, parseLendingMap, type LendingMap } from "../data/lendingSchema";
import { lendingFreshness } from "../data/freshness";
import { FEED_FILE, parseFeed, type LiqFeed } from "../liqHistory/feed";

type Fetch = typeof fetch;

async function getJson(url: string, fetchImpl: Fetch): Promise<unknown> {
  const r = await fetchImpl(url, { cache: "no-store", signal: AbortSignal.timeout(4000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

const BUNDLED: Record<string, () => Promise<unknown>> = {
  "map-SOL.json": () => import("../../public/data/map-SOL.json").then((m) => m.default),
  "map-BTC.json": () => import("../../public/data/map-BTC.json").then((m) => m.default),
  "map-ETH.json": () => import("../../public/data/map-ETH.json").then((m) => m.default),
  "lending-SOL.json": () => import("../../public/data/lending-SOL.json").then((m) => m.default),
};

export async function newest<T extends { generatedAt: string }>(
  file: string,
  read: ((x: unknown) => x is T) | ((x: unknown) => T | null),
  fetchImpl: Fetch,
): Promise<T | null> {
  const [remote, local] = await Promise.allSettled([getJson(`${DATA_BASE_URL}/${file}`, fetchImpl), BUNDLED[file]?.() ?? Promise.reject()]);
  const r = remote.status === "fulfilled" ? readWith(read, remote.value) : null;
  const l = local.status === "fulfilled" ? readWith(read, local.value) : null;
  if (r && (!l || r.generatedAt >= l.generatedAt)) return r;
  return l;
}

export const loadMarketMap = (symbol: string, fetchImpl: Fetch = fetch) => newest<MarketMap>(`map-${symbol}.json`, isMarketMap, fetchImpl);

/** The lending levels when present and not expired (SOL only). */
export async function loadLendingMap(symbol: string, nowMs: number, fetchImpl: Fetch = fetch): Promise<LendingMap | null> {
  if (symbol !== "SOL") return null;
  const m = await newest<LendingMap>(`lending-${symbol}.json`, parseLendingMap, fetchImpl);
  if (!m) return null;
  const f = lendingFreshness(oldestPartAt(m), nowMs);
  return f.level === "fresh" || f.level === "stale" ? m : null;
}

/** The live liquidations feed (lib/liqHistory/feed.ts); no bundled copy (an old feed says nothing about "latest"). */
export async function loadLiqFeed(fetchImpl: Fetch = fetch): Promise<LiqFeed | null> {
  return parseFeed(await getJson(`${DATA_BASE_URL}/${FEED_FILE}`, fetchImpl));
}

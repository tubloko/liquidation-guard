// Where the pulse points: the lead market's map, a replay of the last one to two hours (the map-history share URL,
// lib/data/historyUrl.ts), its link card, and the "Latest liquidations" strip on the map. Pure.
import { hourFloor } from "../data/history";
import { historyPath } from "../data/historyUrl";
import type { PulseMarket } from "./series";

/** Section id of the Latest liquidations strip on /map/<symbol> (components/map/LiqFeedStrip.tsx). */
export const FEED_ANCHOR = "latest-liquidations";

export interface PulseLinks { map: string; replay: string; card: string; feed: string }

/**
 * Replay window: from the start of the previous UTC hour (a stored hourly map exists for it) to now rounded down to
 * 10 minutes, so 1–2 h. `site` "" gives paths for in-app links.
 */
export function pulseLinks(symbol: PulseMarket, nowMs: number, site = ""): PulseLinks {
  const base = site.replace(/\/+$/, "");
  const from = hourFloor(nowMs) - 3_600_000;
  const to = Math.floor(nowMs / 600_000) * 600_000;
  const replay = historyPath(symbol, { kind: "replay", from, to });
  return {
    map: `${base}/map/${symbol}`,
    replay: `${base}${replay}`,
    card: `${base}${replay}/opengraph-image`,
    feed: `${base}/map/${symbol}#${FEED_ANCHOR}`,
  };
}

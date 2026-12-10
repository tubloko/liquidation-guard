// Link cards for shared map-history URLs (/map/<M>/at/<t>, /map/<M>/replay/<from>/<to>; lib/data/historyUrl.ts).
// Pure models; the routes load the history files (lib/data/fetchHistory.ts) and draw them with lib/og/mapCardView.tsx.
// Only our own aggregates plus the snapshots' mark prices (attributed to Jupiter).
import type { MarketMap } from "@kroklabs/core/map/schema";
import { pricePath, type HistoryRow } from "../data/history";
import { replayFrames, replaySummary, replayWindow, type ReplaySummary } from "../data/replay";
import { fmtRangeLabel, fmtWhenLabel } from "../data/historyUrl";
import { fmtPrice, fmtUsd } from "../format";
import { cardBars, cardModel, type CardBar, type CardModel } from "./mapCard";

/** A card of a time that is over (its files no longer change): browsers 1 h, the CDN 1 day, stale for a week. */
export const PAST_CARD_CACHE_CONTROL = "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800";
/** A time is "over" once its last hourly map and rows are certainly written. */
export const SETTLED_MS = 2 * 3_600_000;

const c = (n: number) => fmtUsd(n, { compact: true });
const signedPct = (f: number) => `${f > 0 ? "+" : f < 0 ? "−" : ""}${(Math.abs(f) * 100).toFixed(1)}%`;

export interface AtCard extends CardModel { title: string }

/** The stored map of one hour, as the live card draws it, titled with its time. */
export function atCardModel(map: MarketMap): AtCard {
  const t = Date.parse(map.generatedAt);
  const m = cardModel(map, null, t);
  return { ...m, title: `${map.market} map · ${fmtWhenLabel(t)}`, footer: "Positions decoded from chain · mark: Powered by Jupiter", stale: false };
}

export interface ReplayBar extends CardBar { goneLong: boolean; goneShort: boolean }
export interface ReplayCard {
  symbol: string;
  title: string;
  range: string;
  price: string;
  longs: string;
  longsN: string;
  shorts: string;
  oi: string | null;
  bars: ReplayBar[];
  /** 0..1 positions on the bar axis: the start mark (centre), the end mark, the path's low and high. */
  endAt: number;
  loAt: number;
  hiAt: number;
  windowPct: number;
  footer: string;
  summary: ReplaySummary;
}

export function replayCardModel(map: MarketMap, rows: readonly HistoryRow[], to: number, nBars = 48): ReplayCard | null {
  const frames = replayFrames(map, pricePath(rows, Date.parse(map.generatedAt), to));
  const s = replaySummary(frames, rows);
  if (!s || frames.length < 2) return null;
  const windowPct = replayWindow(s.startMark, s.lo, s.hi);
  const lo = s.startMark * (1 - windowPct), w = (2 * s.startMark * windowPct) / nBars;
  const at = (p: number) => Math.min(1, Math.max(0, (p - lo) / (2 * s.startMark * windowPct)));
  const bars = cardBars(map, null, s.startMark, windowPct, nBars).map((b, k) => {
    const mid = lo + (k + 0.5) * w;
    return { ...b, goneLong: mid >= s.lo && mid < s.startMark, goneShort: mid <= s.hi && mid > s.startMark };
  });
  const oi = s.oi ? `${c(s.oi.longFrom)} → ${c(s.oi.longTo)}` : null;
  return {
    symbol: map.market,
    title: `${map.market} ${signedPct(s.pct)}`,
    range: fmtRangeLabel(s.from, s.to),
    price: `${fmtPrice(s.startMark)} → ${fmtPrice(s.endMark)}${s.lo < Math.min(s.startMark, s.endMark) * 0.995 ? ` · low ${fmtPrice(s.lo)}` : ""}${s.hi > Math.max(s.startMark, s.endMark) * 1.005 ? ` · high ${fmtPrice(s.hi)}` : ""}`,
    longs: c(s.long.usd),
    longsN: `${s.long.n.toLocaleString("en-US")} positions`,
    shorts: c(s.short.usd),
    oi,
    bars,
    endAt: at(s.endMark),
    loAt: at(s.lo),
    hiAt: at(s.hi),
    windowPct,
    footer: "Levels: the map at the start · positions decoded from chain · mark: Powered by Jupiter",
    summary: s,
  };
}

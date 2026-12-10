// Numbers and bars for the dynamic link-card image of /map/[symbol] (app/map/[symbol]/opengraph-image.tsx). Pure;
// tested. Only our own aggregates (on-chain positions and lending levels) plus the snapshot's mark price.
import type { LendingMap } from "../data/lendingSchema";
import type { BucketMap, MarketMap } from "@kroklabs/core/map/schema";
import { liquidatedWithin } from "@kroklabs/core/map/queries";
import { fmtAge, fmtPrice, fmtUsd } from "../format";
import { MAP_EXPIRED_MS, mapFreshness } from "../data/freshness";

/** Browsers 5 min, the CDN 10 min, a stale copy for up to 1 h while a fresh one renders. */
export const CARD_CACHE_CONTROL = "public, max-age=300, s-maxage=600, stale-while-revalidate=3600";
/** The generic card (no snapshot): short, so a transient outage does not stick. */
export const FALLBACK_CACHE_CONTROL = "public, max-age=60, s-maxage=60";
/** A snapshot dated further ahead than this is treated as undated (clock error or a bad file). */
const MAX_FUTURE_MS = 10 * 60_000;

export interface CardBar { long: number; short: number; down: number; up: number }
export interface CardModel {
  symbol: string;
  mark: string;
  oi: string;
  oiSplit: string;
  moves: { pct: number; longs: string; shorts: string; down?: string; up?: string }[];
  bars: CardBar[]; // heights 0..1, left = lowest price
  markAt: number; // 0..1 position of the mark on the bar axis
  footer: string;
  stale: boolean;
  hasLending: boolean;
}

const c = (n: number) => fmtUsd(n, { compact: true });

const amt = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

/**
 * `nBars` equal price bins over mark ± windowPct; heights share one linear scale (lending outliers clipped at 1).
 * Lending levels the mark has already passed ("SOL falls" levels above it, "SOL rises" levels below it) are left out.
 * Non-numeric bucket entries count as 0, so a bad file can only shrink the bars, not break the card.
 */
export function cardBars(map: BucketMap, lending: BucketMap | null, mark: number, windowPct = 0.25, nBars = 48): CardBar[] {
  const lo = mark * (1 - windowPct);
  const w = (2 * mark * windowPct) / nBars;
  const raw = Array.from({ length: nBars }, () => ({ long: 0, short: 0, down: 0, up: 0 }));
  const add = (m: BucketMap, isLending: boolean) => {
    for (const b of Array.isArray(m.buckets) ? m.buckets : []) {
      if (!Array.isArray(b)) continue;
      const price = m.start + (Number(b[0]) + 0.5) * m.step;
      const k = Math.floor((price - lo) / w);
      if (!(k >= 0 && k < nBars)) continue;
      if (isLending) {
        if (price <= mark) raw[k].down += amt(b[1]);
        if (price >= mark) raw[k].up += amt(b[3]);
      } else {
        raw[k].long += amt(b[1]);
        raw[k].short += amt(b[3]);
      }
    }
  };
  add(map, false);
  if (lending) add(lending, true);
  // Same rule as the page chart's "both" view: a few whale-sized lending bins are clipped so the perps bars stay readable.
  const perpsPeak = Math.max(0, ...raw.map((b) => Math.max(b.long, b.short)));
  const lend = raw.flatMap((b) => [b.down, b.up]).filter((v) => v > 0).sort((a, b) => a - b);
  const lendCap = lend.length ? Math.max(perpsPeak * 1.5, lend[Math.floor(lend.length * 0.95)] ?? 0) : 0;
  const peak = Math.max(1, perpsPeak, Math.min(lend[lend.length - 1] ?? 0, lendCap));
  const h = (v: number) => Math.min(1, v / peak);
  return raw.map((b) => ({ long: h(b.long), short: h(b.short), down: h(b.down), up: h(b.up) }));
}

export function cardModel(map: MarketMap, lending: LendingMap | null, nowMs: number): CardModel {
  const mark = map.mark;
  const moves = [0.05, 0.1].map((pct) => {
    const w = liquidatedWithin(map, mark, pct);
    const l = lending ? liquidatedWithin(lending, mark, pct) : null;
    return { pct, longs: c(w.long.usd), shorts: c(w.short.usd), ...(l ? { down: c(l.long.usd), up: c(l.short.usd) } : {}) };
  });
  const t = Date.parse(map.generatedAt);
  const dated = Number.isFinite(t) && t <= nowMs + MAX_FUTURE_MS;
  const f = dated ? mapFreshness(map.generatedAt, nowMs) : { ageMs: null, level: "unknown" as const };
  const when = dated ? new Date(t).toISOString().slice(11, 16) : null;
  return {
    symbol: map.market,
    mark: fmtPrice(mark),
    oi: c(map.totals.long.usd + map.totals.short.usd),
    oiSplit: `${c(map.totals.long.usd)} long · ${c(map.totals.short.usd)} short`,
    moves,
    bars: cardBars(map, lending, mark),
    markAt: 0.5,
    footer: `${when ? `Snapshot ${when} UTC` : "Snapshot time unknown"}${f.ageMs !== null && f.ageMs > 30 * 60_000 ? ` (${fmtAge(f.ageMs)} old)` : ""} · positions decoded from chain · mark: Powered by Jupiter`,
    stale: f.ageMs === null || f.ageMs > MAP_EXPIRED_MS || !(mark > 0),
    hasLending: !!lending,
  };
}

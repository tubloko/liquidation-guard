// Pure queries over a MarketMap. A bucket counts as inside a price range when its midpoint is inside.
import type { BucketMap } from "./schema.ts";

export interface SideSum { usd: number; n: number }
const mid = (m: BucketMap, i: number) => m.start + (i + 0.5) * m.step;

/** Longs / shorts whose liquidation price lies in [lo, hi]. */
export function sumInRange(m: BucketMap, lo: number, hi: number): { long: SideSum; short: SideSum } {
  const out = { long: { usd: 0, n: 0 }, short: { usd: 0, n: 0 } };
  for (const [i, lu, ln, su, sn] of m.buckets) {
    const p = mid(m, i);
    if (p < lo || p > hi) continue;
    out.long.usd += lu; out.long.n += ln;
    out.short.usd += su; out.short.n += sn;
  }
  return out;
}

/** Position value that liquidates if the price moves `pct` from `mark`: longs below, shorts above. */
export function liquidatedWithin(m: BucketMap, mark: number, pct: number): { long: SideSum; short: SideSum } {
  return { long: sumInRange(m, mark * (1 - pct), mark).long, short: sumInRange(m, mark, mark * (1 + pct)).short };
}

/**
 * Same-side positions that liquidate before one at `liq` as the price moves from `mark` toward it.
 * Counted by bucket: buckets strictly between the position's own bucket and the mark's bucket (mark bucket included).
 * The one definition of "liquidates before you": used by the positions table and by the what-if slider tile.
 */
export function aheadInQueue(m: BucketMap, side: "long" | "short", mark: number, liq: number): SideSum {
  const iL = Math.floor((liq - m.start) / m.step);
  const iM = Math.floor((mark - m.start) / m.step);
  const out = { usd: 0, n: 0 };
  for (const [i, lu, ln, su, sn] of m.buckets) {
    if (side === "long" && i > iL && i <= iM) { out.usd += lu; out.n += ln; }
    if (side === "short" && i < iL && i >= iM) { out.usd += su; out.n += sn; }
  }
  return out;
}

/** Total of all bucketed + overflow entries (consistency check against totals). */
export function bucketTotals(m: BucketMap): { long: SideSum; short: SideSum } {
  const out = { long: { usd: 0, n: 0 }, short: { usd: 0, n: 0 } };
  for (const [, lu, ln, su, sn] of m.buckets) { out.long.usd += lu; out.long.n += ln; out.short.usd += su; out.short.n += sn; }
  for (const o of [m.overflow.below, m.overflow.above]) { out.long.usd += o.longUsd; out.long.n += o.longN; out.short.usd += o.shortUsd; out.short.n += o.shortN; }
  return out;
}

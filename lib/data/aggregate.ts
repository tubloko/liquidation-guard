// Pure aggregation of liquidation prices into price buckets (used by the collector; tested).
import { MAP_SCHEMA, type Bucket, type MarketMap } from "@kroklabs/core/map/schema";

export interface LiqPoint { side: "long" | "short"; liq: number; sizeUsd: number; collateralUsd: number }

/** A "nice" bucket width near `target` (1, 2, 2.5, 5 x 10^k). */
export function niceStep(target: number): number {
  if (!(target > 0)) throw new Error("step target must be > 0");
  const k = Math.floor(Math.log10(target));
  const base = 10 ** k;
  for (const m of [1, 2, 2.5, 5, 10]) if (m * base >= target) return m * base;
  return 10 * base;
}

export interface AggregateOpts { bucketPct?: number; rangePct?: number }

export function aggregate(
  market: string,
  points: LiqPoint[],
  mark: number,
  meta: { generatedAt: string; slot: number; scannedAccounts: number },
  o: AggregateOpts = {},
): MarketMap {
  const bucketPct = o.bucketPct ?? 0.0025;
  const rangePct = o.rangePct ?? 0.5;
  const step = niceStep(mark * bucketPct);
  const start = Math.floor((mark * (1 - rangePct)) / step) * step;
  const end = Math.ceil((mark * (1 + rangePct)) / step) * step;
  const nBuckets = Math.round((end - start) / step);
  const acc = new Map<number, Bucket>();
  const overflow = { below: { longUsd: 0, longN: 0, shortUsd: 0, shortN: 0 }, above: { longUsd: 0, longN: 0, shortUsd: 0, shortN: 0 } };
  const totals = { long: { usd: 0, n: 0, collateralUsd: 0 }, short: { usd: 0, n: 0, collateralUsd: 0 } };
  for (const p of points) {
    const t = totals[p.side];
    t.usd += p.sizeUsd;
    t.n += 1;
    t.collateralUsd += p.collateralUsd;
    const i = Math.floor((p.liq - start) / step);
    if (i < 0 || i >= nBuckets) {
      const ov = i < 0 ? overflow.below : overflow.above;
      if (p.side === "long") { ov.longUsd += p.sizeUsd; ov.longN++; } else { ov.shortUsd += p.sizeUsd; ov.shortN++; }
      continue;
    }
    const b = acc.get(i) ?? ([i, 0, 0, 0, 0] as Bucket);
    if (p.side === "long") { b[1] += p.sizeUsd; b[2]++; } else { b[3] += p.sizeUsd; b[4]++; }
    acc.set(i, b);
  }
  const r = (x: number) => Math.round(x);
  const buckets = [...acc.values()].sort((a, b) => a[0] - b[0]).map((b) => [b[0], r(b[1]), b[2], r(b[3]), b[4]] as Bucket);
  const rt = (s: { usd: number; n: number; collateralUsd: number }) => ({ usd: r(s.usd), n: s.n, collateralUsd: r(s.collateralUsd) });
  const ro = (s: typeof overflow.below) => ({ longUsd: r(s.longUsd), longN: s.longN, shortUsd: r(s.shortUsd), shortN: s.shortN });
  return {
    schema: MAP_SCHEMA, market, generatedAt: meta.generatedAt, slot: meta.slot, mark, start, step, buckets,
    overflow: { below: ro(overflow.below), above: ro(overflow.above) },
    totals: { long: rt(totals.long), short: rt(totals.short) }, nBuckets, scannedAccounts: meta.scannedAccounts,
  };
}

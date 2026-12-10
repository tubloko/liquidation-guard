// Display-only re-binning of the market map: adjacent price buckets are merged so a bar is never thinner than
// `minPx` on screen. Sums only; the published buckets and every query in lib/data stay untouched.
import type { BucketMap, MarketMap } from "@kroklabs/core/map/schema";

export interface Bin { p0: number; p1: number; long: number; longN: number; short: number; shortN: number }

export function rebin(map: MarketMap, lo: number, hi: number, widthPx: number, minPx = 3): Bin[] {
  if (!(hi > lo) || !(widthPx > 0)) return [];
  const pxPerBucket = (map.step / (hi - lo)) * widthPx;
  const g = Math.max(1, Math.ceil(minPx / pxPerBucket));
  const by = new Map<number, Bin>();
  for (const [i, lu, ln, su, sn] of map.buckets) {
    const p0 = map.start + i * map.step;
    if (p0 + map.step <= lo || p0 >= hi) continue;
    const k = Math.floor(i / g);
    let b = by.get(k);
    if (!b) by.set(k, (b = { p0: map.start + k * g * map.step, p1: map.start + (k + 1) * g * map.step, long: 0, longN: 0, short: 0, shortN: 0 }));
    b.long += lu; b.longN += ln; b.short += su; b.shortN += sn;
  }
  return [...by.values()].sort((a, b) => a.p0 - b.p0);
}

/** "Nice" upper bound for an axis (1, 2, 2.5, 5 × 10^n). */
export function niceMax(v: number): number {
  if (!(v > 0)) return 1;
  const e = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 2, 2.5, 5, 10]) if (v <= m * e) return m * e;
  return 10 * e;
}

/** Display bin width for a window: the map's bucket step, merged so a bar is never thinner than `minPx`. */
export function binWidth(step: number, lo: number, hi: number, widthPx: number, minPx = 3): number {
  if (!(hi > lo) || !(widthPx > 0) || !(step > 0)) return step;
  const pxPerBucket = (step / (hi - lo)) * widthPx;
  return step * Math.max(1, Math.ceil(minPx / pxPerBucket));
}

/**
 * Re-binning on absolute price bins of width `w` (k*w .. (k+1)*w), so two maps with different grids (the perps map and
 * the lending map) land in the same display bins. Each published bucket goes to the bin holding its midpoint.
 */
export function rebinAbs(map: BucketMap, lo: number, hi: number, w: number): Bin[] {
  if (!(hi > lo) || !(w > 0)) return [];
  const by = new Map<number, Bin>();
  for (const [i, lu, ln, su, sn] of map.buckets) {
    const mid = map.start + (i + 0.5) * map.step;
    if (mid < lo - w || mid > hi + w) continue;
    const k = Math.floor(mid / w);
    let b = by.get(k);
    if (!b) by.set(k, (b = { p0: k * w, p1: (k + 1) * w, long: 0, longN: 0, short: 0, shortN: 0 }));
    b.long += lu; b.longN += ln; b.short += su; b.shortN += sn;
  }
  return [...by.values()].filter((b) => b.p1 > lo && b.p0 < hi).sort((a, b) => a.p0 - b.p0);
}

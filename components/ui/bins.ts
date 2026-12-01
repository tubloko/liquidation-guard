// Display-only re-binning of the market map: adjacent price buckets are merged so a bar is never thinner than
// `minPx` on screen. Sums only; the published buckets and every query in lib/data stay untouched.
import type { MarketMap } from "@/lib/data/mapSchema";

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

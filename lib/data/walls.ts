// Biggest walls: the largest clusters of liquidation levels still ahead of the mark. Pure; tested.
// A wall is the densest price span about `spanPct` of the mark wide (a few adjacent buckets summed), picked greedily
// without overlap: longs below the mark (they go as the price falls), shorts above it.
import type { BucketMap } from "@kroklabs/core/map/schema";

export interface Wall {
  side: "long" | "short";
  /** Price span of the wall (bucket edges) and its size-weighted centre. */
  lo: number;
  hi: number;
  price: number;
  usd: number;
  n: number;
  /** Centre against the mark (negative = below). */
  dist: number;
}

export function walls(map: BucketMap, mark: number, top = 5, spanPct = 0.01): Wall[] {
  if (!(mark > 0) || !(map.step > 0)) return [];
  const k = Math.max(1, Math.round((mark * spanPct) / map.step));
  const out: Wall[] = [];
  for (const side of ["long", "short"] as const) {
    // bucket index -> [usd, n], only levels on the side of the mark they are waiting for
    const by = new Map<number, [number, number]>();
    for (const [i, lu, ln, su, sn] of map.buckets) {
      const mid = map.start + (i + 0.5) * map.step;
      if (side === "long" ? mid >= mark || !(lu > 0) : mid <= mark || !(su > 0)) continue;
      by.set(i, side === "long" ? [lu, ln] : [su, sn]);
    }
    const used = new Set<number>();
    for (let pick = 0; pick < top; pick++) {
      let best = -1, bestUsd = 0;
      for (const i of by.keys()) {
        let usd = 0, blocked = false;
        for (let j = i; j < i + k; j++) {
          if (used.has(j)) { blocked = true; break; }
          usd += by.get(j)?.[0] ?? 0;
        }
        if (!blocked && usd > bestUsd) (bestUsd = usd), (best = i);
      }
      if (best < 0) break;
      let usd = 0, n = 0, wsum = 0;
      for (let j = best; j < best + k; j++) {
        used.add(j);
        const v = by.get(j);
        if (!v) continue;
        usd += v[0];
        n += v[1];
        wsum += v[0] * (map.start + (j + 0.5) * map.step);
      }
      const price = wsum / usd;
      out.push({ side, lo: map.start + best * map.step, hi: map.start + (best + k) * map.step, price, usd, n, dist: price / mark - 1 });
    }
  }
  return out.sort((a, b) => b.usd - a.usd).slice(0, top);
}

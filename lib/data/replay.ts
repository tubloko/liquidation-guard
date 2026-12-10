// Cascade replay: what a stored map's levels say a price path liquidated. Pure; tested (test/mapHistory.test.ts).
//
// The levels are the map at the start of the replay (lib/data/history.ts, one map per UTC hour); the path is the
// ~10-min marks of the row history. A long counts once the path's running low reaches its bucket, a short once the
// running high does (the bucket-midpoint rule of packages/core/src/map/queries.ts, so the numbers agree with the map tiles).
// Levels drift between snapshots (fees, new and closed positions), so this is "what the start map had in the way",
// shown next to the measured change in open interest, which also counts closes.
import type { BucketMap } from "@kroklabs/core/map/schema";
import { sumInRange, type SideSum } from "@kroklabs/core/map/queries";
import { rowAt, type HistoryRow, type PathPoint } from "./history";

export interface ReplayFrame {
  t: number;
  mark: number;
  /** Running low / high of the path so far (the start mark included). */
  lo: number;
  hi: number;
  /** Longs liquidated on the way down so far, shorts on the way up. */
  long: SideSum;
  short: SideSum;
}

const ZERO: SideSum = { usd: 0, n: 0 };

/** One frame per path point, starting with the map's own time and mark. Points before the map are ignored. */
export function replayFrames(map: BucketMap, path: readonly PathPoint[]): ReplayFrame[] {
  const start = map.mark;
  const t0 = Date.parse(map.generatedAt);
  let lo = start, hi = start;
  const frames: ReplayFrame[] = [{ t: t0, mark: start, lo, hi, long: ZERO, short: ZERO }];
  for (const p of path) {
    if (!(p.t > t0) || !(p.mark > 0)) continue;
    lo = Math.min(lo, p.mark);
    hi = Math.max(hi, p.mark);
    frames.push({
      t: p.t,
      mark: p.mark,
      lo,
      hi,
      long: lo < start ? sumInRange(map, lo, start).long : ZERO,
      short: hi > start ? sumInRange(map, start, hi).short : ZERO,
    });
  }
  return frames;
}

export interface ReplaySummary {
  from: number;
  to: number;
  startMark: number;
  endMark: number;
  lo: number;
  hi: number;
  /** End mark against the start mark. */
  pct: number;
  long: SideSum;
  short: SideSum;
  /** Open interest at the start and the end (rows), when both ends have a row within 30 min. */
  oi: { longFrom: number; longTo: number; shortFrom: number; shortTo: number } | null;
}

export function replaySummary(frames: readonly ReplayFrame[], rows: readonly HistoryRow[]): ReplaySummary | null {
  if (!frames.length) return null;
  const a = frames[0], z = frames[frames.length - 1];
  const ra = rowAt(rows, a.t), rz = rowAt(rows, z.t);
  return {
    from: a.t,
    to: z.t,
    startMark: a.mark,
    endMark: z.mark,
    lo: z.lo,
    hi: z.hi,
    pct: z.mark / a.mark - 1,
    long: z.long,
    short: z.short,
    oi: ra && rz && ra !== rz ? { longFrom: ra.long.usd, longTo: rz.long.usd, shortFrom: ra.short.usd, shortTo: rz.short.usd } : null,
  };
}

/** The frame shown at animation progress 0..1 (the path is time-ordered; progress runs through it evenly in time). */
export function frameAt(frames: readonly ReplayFrame[], progress: number): ReplayFrame | null {
  if (!frames.length) return null;
  const p = Math.min(1, Math.max(0, progress));
  const t = frames[0].t + p * (frames[frames.length - 1].t - frames[0].t);
  let k = 0;
  while (k + 1 < frames.length && frames[k + 1].t <= t) k++;
  return frames[k];
}

/** Price window of the chart for a replay: wide enough for the path's low and high, from the map page's choices. */
export function replayWindow(startMark: number, lo: number, hi: number, choices = [0.1, 0.25, 0.5]): number {
  const need = Math.max(1 - lo / startMark, hi / startMark - 1) * 1.05;
  return choices.find((c) => c >= need) ?? choices[choices.length - 1];
}

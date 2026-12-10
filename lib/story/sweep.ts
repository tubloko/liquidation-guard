// The Sweep (landing story, M3): the scroll position is a SOL price move, and the story's numbers are what the
// real snapshot says that move liquidates. Pure: the component (components/home/SweepStory.tsx) only formats and
// paints what these functions return, and test/sweep.test.ts checks them against the bundled snapshot.
import type { BucketMap } from "@kroklabs/core/map/schema";

export interface Swept { usd: number; n: number }

/**
 * Position value liquidated when the price travels from `from` to `to`: longs when it falls, shorts when it rises.
 * A bucket counts when its midpoint lies in the travelled range (both ends included) — the rule of
 * packages/core/src/map/queries.ts (sumInRange / liquidatedWithin), so the story agrees with the map tiles.
 */
export function swept(map: BucketMap, from: number, to: number): Swept {
  const down = to < from, lo = Math.min(from, to), hi = Math.max(from, to);
  let usd = 0, n = 0;
  for (const [i, lu, ln, su, sn] of map.buckets) {
    const p = map.start + (i + 0.5) * map.step;
    if (p < lo || p > hi) continue;
    if (down) {
      usd += lu;
      n += ln;
    } else {
      usd += su;
      n += sn;
    }
  }
  return { usd, n };
}

export const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
export const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

/** Deepest move of the story (the price falls 22%), the move the static version shows, and the example long. */
export const STORY_MAX_MOVE = -0.22;
export const STORY_STATIC_MOVE = -0.1;
export const EXAMPLE_LIQ_MOVE = -0.15;
/** Captions hand over at these fractions of the section. */
export const STORY_STEPS = [0.16, 0.5, 0.78] as const;

/** Price move (fraction of the mark, <= 0) at scroll progress 0..1: flat at first, eased, flat at the end. */
export function storyMove(progress: number): number {
  const m = STORY_MAX_MOVE * easeInOut(clamp01((clamp01(progress) - 0.12) / 0.7));
  return m === 0 ? 0 : m; // no negative zero
}
export function storyStep(progress: number): 0 | 1 | 2 | 3 {
  return progress < STORY_STEPS[0] ? 0 : progress < STORY_STEPS[1] ? 1 : progress < STORY_STEPS[2] ? 2 : 3;
}

export interface StoryFrame {
  move: number;
  price: number;
  /** Longs liquidated between the mark and `price`. */
  swept: Swept;
  step: 0 | 1 | 2 | 3;
  /** The example long's marker is shown (last beat). */
  showExample: boolean;
}

/** Everything the story shows at one scroll position. `staticView` = the reduced-motion version (fixed at -10%). */
export function storyFrame(map: BucketMap, mark: number, progress: number, staticView = false): StoryFrame {
  const move = staticView ? STORY_STATIC_MOVE : storyMove(progress);
  const price = mark * (1 + move);
  return { move, price, swept: swept(map, mark, price), step: staticView ? 3 : storyStep(progress), showExample: staticView || progress > STORY_STEPS[2] };
}

/** Numbers of the fixed captions: the -10% cascade and what liquidates before the example long. */
export function storyFacts(map: BucketMap, mark: number) {
  return {
    positions: map.totals.long.n + map.totals.short.n,
    tenPercent: swept(map, mark, mark * (1 + STORY_STATIC_MOVE)),
    exampleLiq: mark * (1 + EXAMPLE_LIQ_MOVE),
    beforeExample: swept(map, mark, mark * (1 + EXAMPLE_LIQ_MOVE)),
  };
}

export interface StoryBin { lo: number; hi: number; long: number; short: number }
/** Display bins of the story chart over [mark * (1 - win), mark * (1 + win)]: sums are kept, only merged for width. */
export function storyBins(map: BucketMap, mark: number, win: number, n: number): StoryBin[] {
  const lo = mark * (1 - win), hi = mark * (1 + win), w = (hi - lo) / n;
  const out: StoryBin[] = Array.from({ length: n }, (_, i) => ({ lo: lo + i * w, hi: lo + (i + 1) * w, long: 0, short: 0 }));
  for (const [i, lu, , su] of map.buckets) {
    const p = map.start + (i + 0.5) * map.step;
    if (p < lo || p >= hi) continue;
    const b = out[Math.min(n - 1, Math.floor((p - lo) / w))];
    b.long += lu;
    b.short += su;
  }
  return out;
}

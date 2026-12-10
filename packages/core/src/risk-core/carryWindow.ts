// Picks the baseline for the measured Jupiter carry: the collector snapshot's custody sample when it is 5 min to
// 3 h older than the live read, otherwise the first sample this session saw. Pure.
import { measuredHourlyRate, type CumSample } from "./jupiterCarry.ts";

export interface MeasuredRate { rate: number; windowMin: number }

const MIN_WINDOW = 300n;
const MAX_WINDOW = 3n * 3600n;

export function measuredRates<K extends string>(
  current: Partial<Record<K, CumSample>>,
  snapshot: Partial<Record<K, CumSample>>,
  session: Partial<Record<K, CumSample>>,
): Partial<Record<K, MeasuredRate>> {
  const out: Partial<Record<K, MeasuredRate>> = {};
  for (const k of Object.keys(current) as K[]) {
    const cur = current[k];
    if (!cur) continue;
    const candidates = [snapshot[k], session[k]].filter((s): s is CumSample => {
      if (!s) return false;
      const dt = cur.t - s.t;
      return dt >= MIN_WINDOW && dt <= MAX_WINDOW;
    });
    for (const base of candidates) {
      const r = measuredHourlyRate(base, cur, MIN_WINDOW);
      if (r !== null) {
        out[k] = { rate: r, windowMin: Number(cur.t - base.t) / 60 };
        break;
      }
    }
  }
  return out;
}

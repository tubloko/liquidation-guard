// Which markets a live-mark cycle reads, and when the next cycle is due (pure; lib/hooks/useLiveMarks.ts runs it).
// Each subscriber asks for some markets at some interval; a market is read at the SHORTEST interval anyone asked
// for it, and only markets somebody asked for are read at all. So an idle page costs nothing, the header ticker
// costs one slow request, and only a cockpit with open positions reads those positions' markets every 5 s.
export interface MarkSub<M extends string = string> { markets: readonly M[]; everyMs: number }

/** market -> shortest interval requested for it. */
export function wantedIntervals<M extends string>(subs: Iterable<MarkSub<M>>): Map<M, number> {
  const out = new Map<M, number>();
  for (const s of subs) for (const m of s.markets) out.set(m, Math.min(out.get(m) ?? Infinity, s.everyMs));
  return out;
}

/** Markets due at `now` (never read, or read at least their interval ago; `slackMs` absorbs timer jitter). */
export function dueMarkets<M extends string>(wanted: Map<M, number>, lastRead: Map<M, number>, now: number, slackMs = 250): M[] {
  return [...wanted.entries()].filter(([m, every]) => now - (lastRead.get(m) ?? -Infinity) >= every - slackMs).map(([m]) => m);
}

/** Delay until the next market is due, or null when nothing is wanted. */
export function nextDelay<M extends string>(wanted: Map<M, number>, lastRead: Map<M, number>, now: number): number | null {
  if (!wanted.size) return null;
  return Math.max(0, Math.min(...[...wanted.entries()].map(([m, every]) => (lastRead.get(m) ?? -Infinity) + every - now)));
}

/** Requests per minute of a set of subscriptions (one request per market read). */
export function requestsPerMinute(subs: Iterable<MarkSub>): number {
  let n = 0;
  for (const every of wantedIntervals(subs).values()) n += 60_000 / every;
  return n;
}

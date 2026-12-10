"use client";
// One live-mark source for the whole tab (Jupiter market-stats, one GET per market read), while the tab is visible.
// Components subscribe to the markets they need at the cadence they need (lib/ui/markSchedule.ts):
//   cockpit   markets with open Jupiter positions every 5 s (SPEC: live numbers tick every 5 s); SOL every 15 s for
//             the market cards when nothing is open there; nothing at all while the watchlist is empty
//   map page  its market every 5 s (as before)       hero map  its market every 10 s
//   header    SOL every 15 s, only when the ticker is actually shown (wide screens)
// Shared, so two components on one page never read the same market twice.
// A tick never lands inside a view transition (lib/ui/tickGate.ts): it is applied when the transition finished.
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { fetchMark, type Marks } from "@/lib/jupiter/prices";
import { MARKETS, type MarketSymbol } from "@kroklabs/core/jupiter/constants";
import { tickGate } from "@/lib/ui/tickGate";
import { dueMarkets, nextDelay, wantedIntervals, type MarkSub } from "@/lib/ui/markSchedule";

export const LIVE_MARKS_MS = 5_000;
export const SLOW_MARKS_MS = 15_000;

export interface LiveMarks {
  /** Latest read of each subscribed market. A market whose latest read failed is absent (never an old price). */
  data: Marks;
  /** Set while the latest cycle returned no price at all. */
  error?: string;
  /** Time of the latest applied cycle; 0 before the first one. */
  updatedAt: number;
  /** Last successfully read price per market (may be older than `data`): display-only views keep it on a failed read. */
  lastGood: Marks;
  /** Time each market was last read successfully. */
  readAt: Partial<Record<MarketSymbol, number>>;
  /** Time of each market's latest finished read, successful or not. */
  triedAt: Partial<Record<MarketSymbol, number>>;
}

const EMPTY: LiveMarks = { data: {}, updatedAt: 0, lastGood: {}, readAt: {}, triedAt: {} };
let state: LiveMarks = EMPTY;
const listeners = new Set<() => void>();
const subs = new Set<MarkSub<MarketSymbol>>();
const lastTry = new Map<MarketSymbol, number>();
let timer: ReturnType<typeof setTimeout> | undefined;
let ctrl: AbortController | null = null;
let bound = false;

/** Read `list` and merge the result into the shared state (a market that was read and failed is dropped from `data`). */
async function read(list: MarketSymbol[], signal: AbortSignal) {
  const res = await Promise.allSettled(list.map((m) => fetchMark(m, signal)));
  if (signal.aborted) return;
  const at = Date.now();
  tickGate.run(() => {
    const wanted = wantedIntervals(subs);
    const data: Marks = {};
    for (const m of wanted.keys()) if (!list.includes(m) && state.data[m] !== undefined) data[m] = state.data[m];
    const readAt = { ...state.readAt }, triedAt = { ...state.triedAt };
    res.forEach((r, i) => {
      triedAt[list[i]] = at;
      if (r.status === "fulfilled") {
        data[list[i]] = r.value;
        readAt[list[i]] = at;
      }
    });
    const error = Object.keys(data).length ? undefined : "Jupiter mark prices unavailable";
    state = { data, updatedAt: at, error, lastGood: { ...state.lastGood, ...data }, readAt, triedAt };
    listeners.forEach((l) => l());
  });
}

/** One cycle: start a read of the markets that are due and sleep until the next one is. Safe to call at any time. */
function cycle() {
  clearTimeout(timer);
  const wanted = wantedIntervals(subs);
  if (!wanted.size) return;
  if (document.visibilityState === "hidden") return; // resumed by visibilitychange
  const now = Date.now();
  const list = dueMarkets(wanted, lastTry, now);
  if (list.length) {
    for (const m of list) lastTry.set(m, now);
    ctrl ??= new AbortController();
    void read(list, ctrl.signal);
  }
  const d = nextDelay(wanted, lastTry, Date.now());
  if (d !== null) timer = setTimeout(cycle, Math.max(250, d));
}

const onVisibility = () => {
  if (document.visibilityState === "visible") cycle();
};

function subscribeMarkets(sub: MarkSub<MarketSymbol>) {
  if (!sub.markets.length) return () => {};
  // A market nobody is reading now is read at once: a price left over from an earlier subscriber is never reused.
  const reading = wantedIntervals(subs);
  for (const m of sub.markets) if (!reading.has(m)) lastTry.delete(m);
  subs.add(sub);
  if (!bound) {
    bound = true;
    document.addEventListener("visibilitychange", onVisibility);
  }
  // A market nobody read yet is read right away; otherwise the running schedule simply picks the new cadence up.
  cycle();
  return () => {
    subs.delete(sub);
    if (!subs.size) {
      clearTimeout(timer);
      ctrl?.abort();
      ctrl = null;
      document.removeEventListener("visibilitychange", onVisibility);
      bound = false;
    }
  };
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

/** Subscribe to `markets` at `everyMs` (an empty list reads nothing) and get the shared state. Compared by value. */
export function useLiveMarks(markets: readonly MarketSymbol[] = MARKETS, everyMs: number = LIVE_MARKS_MS): LiveMarks {
  const key = markets.join(",");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const sub = useMemo<MarkSub<MarketSymbol>>(() => ({ markets: [...markets], everyMs }), [key, everyMs]);
  useEffect(() => subscribeMarkets(sub), [sub]);
  return useSyncExternalStore(subscribe, () => state, () => EMPTY);
}

/** One market's mark for display (header ticker, map views): the last good price is kept when a read fails, with `error` set. `enabled: false` reads nothing. */
export function useLiveMark(symbol: MarketSymbol, everyMs: number = LIVE_MARKS_MS, enabled = true): { data?: number; error?: string; updatedAt: number } {
  const m = useLiveMarks(useMemo(() => (enabled ? [symbol] : []), [symbol, enabled]), everyMs);
  return { data: m.lastGood[symbol], error: m.triedAt[symbol] !== undefined && m.data[symbol] === undefined ? m.error ?? `mark ${symbol} unavailable` : undefined, updatedAt: m.readAt[symbol] ?? 0 };
}

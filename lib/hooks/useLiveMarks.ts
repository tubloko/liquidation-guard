"use client";
// One live-mark source for the whole tab: Jupiter marks every 5 s while the tab is visible, for the markets that
// some mounted component asked for (header ticker: SOL; cockpit: all; map views: their market). One poll loop
// instead of one per component, so the header ring, the odometers and the tables tick together.
// A tick never lands inside a view transition (lib/ui/tickGate.ts): it is applied when the transition finished.
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { fetchMark, type Marks } from "@/lib/jupiter/prices";
import { MARKETS, type MarketSymbol } from "@/lib/jupiter/constants";
import { tickGate } from "@/lib/ui/tickGate";

export const LIVE_MARKS_MS = 5_000;

export interface LiveMarks {
  /** Latest poll result for the subscribed markets. A market whose read failed is absent (never an old price). */
  data: Marks;
  /** Set while the latest poll returned no price at all. */
  error?: string;
  /** Time of the latest applied poll; 0 before the first one. The tick ring restarts on every change. */
  updatedAt: number;
  /** Last successfully read price per market (may be older than `data`): display-only views keep it on a failed read. */
  lastGood: Marks;
}

const EMPTY: LiveMarks = { data: {}, updatedAt: 0, lastGood: {} };
let state: LiveMarks = EMPTY;
const listeners = new Set<() => void>();
const wanted = new Map<MarketSymbol, number>();
let timer: ReturnType<typeof setTimeout> | undefined;
let ctrl: AbortController | null = null;
let gen = 0;
let bound = false;

const symbols = () => MARKETS.filter((m) => (wanted.get(m) ?? 0) > 0);

/** One read of the wanted markets; a newer call (new market, tab visible again) supersedes a running one. */
async function poll() {
  clearTimeout(timer);
  ctrl?.abort();
  const g = ++gen;
  const list = symbols();
  if (!list.length) return;
  if (document.visibilityState === "hidden") return void (timer = setTimeout(poll, LIVE_MARKS_MS));
  ctrl = new AbortController();
  const res = await Promise.allSettled(list.map((m) => fetchMark(m, ctrl!.signal)));
  if (g !== gen) return;
  const data: Marks = {};
  res.forEach((r, i) => {
    if (r.status === "fulfilled") data[list[i]] = r.value;
  });
  const error = Object.keys(data).length ? undefined : "Jupiter mark prices unavailable";
  const updatedAt = Date.now();
  tickGate.run(() => {
    state = { data, updatedAt, error, lastGood: { ...state.lastGood, ...data } };
    listeners.forEach((l) => l());
  });
  timer = setTimeout(poll, LIVE_MARKS_MS);
}

const onVisibility = () => {
  if (document.visibilityState === "visible") void poll();
};

function want(list: readonly MarketSymbol[]) {
  let added = false;
  for (const m of list) {
    const n = wanted.get(m) ?? 0;
    if (n === 0) added = true;
    wanted.set(m, n + 1);
  }
  if (!bound) {
    bound = true;
    document.addEventListener("visibilitychange", onVisibility);
  }
  // A newly wanted market is read right away (not at the next 5 s mark).
  if (added) void poll();
  return () => {
    for (const m of list) wanted.set(m, Math.max(0, (wanted.get(m) ?? 0) - 1));
    if (!symbols().length) {
      clearTimeout(timer);
      ctrl?.abort();
      gen++;
      document.removeEventListener("visibilitychange", onVisibility);
      bound = false;
    }
  };
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

/** Live marks of `markets` (default: all). The list is compared by value. */
export function useLiveMarks(markets: readonly MarketSymbol[] = MARKETS): LiveMarks {
  const key = markets.join(",");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const list = useMemo(() => [...markets], [key]);
  useEffect(() => want(list), [list]);
  return useSyncExternalStore(subscribe, () => state, () => EMPTY);
}

/** One market's mark for display (header ticker, map views): the last good price is kept when a read fails, with `error` set. */
export function useLiveMark(symbol: MarketSymbol): { data?: number; error?: string; updatedAt: number } {
  const m = useLiveMarks(useMemo(() => [symbol], [symbol]));
  return { data: m.lastGood[symbol], error: m.updatedAt > 0 && m.data[symbol] === undefined ? m.error ?? `mark ${symbol} unavailable` : undefined, updatedAt: m.updatedAt };
}

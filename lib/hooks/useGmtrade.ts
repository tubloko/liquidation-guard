"use client";
// Binds the GMTrade loader (lib/gmtrade/loader.ts) to React, like useLending: one loader per tab (the cache survives
// page changes), a refresh every 20 s while the tab is visible (never more often), immediate load of wallets added
// to the list. Reads go through lib/rpc/client.ts (own RPC first, then /api/rpc); prices from GMTrade's keeper API
// (token mints only). Loaded with import() once the cockpit has wallets, so it is not part of the first load.
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { GmtradeLoader } from "@/lib/gmtrade/loader";
import type { VenueState } from "@/lib/multi/loader";
import type { GmtradeWallet } from "@kroklabs/core/gmtrade/wallet";
import { POSITIONS_MS } from "./useMultiWallet";

let loader: Promise<GmtradeLoader> | null = null;
export function getGmtradeLoader(): Promise<GmtradeLoader> {
  if (!loader) loader = Promise.all([import("@/lib/gmtrade/loader"), import("@/lib/gmtrade/io")]).then(([L, io]) => new L.GmtradeLoader({ io: io.rpcGmtradeIo() }));
  return loader;
}

const EMPTY: Record<string, VenueState<GmtradeWallet>> = {};
const NO_CALLS = { gpa: 0, gma: 0, prices: 0, wallets: 0 } as GmtradeLoader["lastCalls"];
const noSubscribe = () => () => {};
const emptySnapshot = () => EMPTY;

export function useGmtrade(addresses: string[], enabled = true) {
  const [l, setL] = useState<GmtradeLoader | null>(null);
  useEffect(() => {
    if (!enabled || l) return;
    let live = true;
    void getGmtradeLoader().then((x) => live && setL(x));
    return () => {
      live = false;
    };
  }, [enabled, l]);
  const state = useSyncExternalStore(l ? l.subscribe : noSubscribe, l ? l.getSnapshot : emptySnapshot, emptySnapshot);
  const key = addresses.join(",");

  useEffect(() => {
    if (enabled && l) l.setWallets(addresses);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled, l]);

  useEffect(() => {
    if (!enabled || !l) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const tick = async () => {
      if (stopped) return;
      if (document.visibilityState === "visible") await l.refresh().catch(() => {});
      if (!stopped) timer = setTimeout(tick, POSITIONS_MS);
    };
    timer = setTimeout(tick, POSITIONS_MS);
    // Back to a visible tab: refresh only if the last one is at least POSITIONS_MS old (never more often than 20 s).
    const onVis = () => document.visibilityState === "visible" && Date.now() - (l.lastCalls.at ?? 0) >= POSITIONS_MS && void l.refresh();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [l, enabled]);

  const retry = useCallback((a: string) => void l?.retry(a), [l]);
  return { state, retry, lastCalls: l?.lastCalls ?? NO_CALLS, ready: !!l };
}

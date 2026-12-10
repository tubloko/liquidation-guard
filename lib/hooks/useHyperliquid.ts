"use client";
// Binds the Hyperliquid loader (lib/hyperliquid/loader.ts) to React, like useGmtrade: one loader per tab (the cache
// survives page changes), a refresh every 20 s while the tab is visible, immediate load of wallets added to the list.
// Reads go straight from the browser to Hyperliquid's public Info API (never through /api/rpc). Loaded with import()
// only when an EVM wallet is on screen, so a Solana-only visitor never downloads it.
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { HyperliquidLoader } from "@/lib/hyperliquid/loader";
import type { VenueState } from "@/lib/multi/loader";
import type { HlWallet } from "@kroklabs/core/hyperliquid/wallet";
import { POSITIONS_MS } from "./useMultiWallet";

let loader: Promise<HyperliquidLoader> | null = null;
export function getHyperliquidLoader(): Promise<HyperliquidLoader> {
  if (!loader) loader = Promise.all([import("@/lib/hyperliquid/loader"), import("@/lib/hyperliquid/api")]).then(([L, api]) => new L.HyperliquidLoader({ io: api.httpHlIo() }));
  return loader;
}

const EMPTY: Record<string, VenueState<HlWallet>> = {};
const noSubscribe = () => () => {};
const emptySnapshot = () => EMPTY;

export function useHyperliquid(addresses: string[], enabled = true) {
  const on = enabled && addresses.length > 0;
  const [l, setL] = useState<HyperliquidLoader | null>(null);
  useEffect(() => {
    if (!on || l) return;
    let live = true;
    void getHyperliquidLoader().then((x) => live && setL(x));
    return () => {
      live = false;
    };
  }, [on, l]);
  const state = useSyncExternalStore(l ? l.subscribe : noSubscribe, l ? l.getSnapshot : emptySnapshot, emptySnapshot);
  const key = addresses.join(",");

  useEffect(() => {
    if (enabled && l) l.setWallets(addresses);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled, l]);

  useEffect(() => {
    if (!on || !l) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const tick = async () => {
      if (stopped) return;
      if (document.visibilityState === "visible") await l.refresh().catch(() => {});
      if (!stopped) timer = setTimeout(tick, POSITIONS_MS);
    };
    timer = setTimeout(tick, POSITIONS_MS);
    const onVis = () => document.visibilityState === "visible" && Date.now() - (l.lastCalls.at ?? 0) >= POSITIONS_MS && void l.refresh();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [l, on]);

  const retry = useCallback((a: string) => void l?.retry(a), [l]);
  return { state, retry, ready: !!l };
}

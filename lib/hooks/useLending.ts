"use client";
// Binds the per-wallet lending loader (lib/lending/loader.ts) to React, like useMultiWallet does for perps: one loader
// per tab (the cache survives page changes), a refresh every 20 s while the tab is visible (never more often than
// the perps positions), immediate load of wallets added to the list. Reads go through lib/rpc/client.ts: the user's
// own RPC first, then /api/rpc.
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { rpcLendingIo } from "@/lib/lending/io";
import { LendingLoader } from "@/lib/lending/loader";
import type { VenueState } from "@/lib/multi/loader";
import type { LendingWallet } from "@/lib/lending/wallet";
import { POSITIONS_MS } from "./useMultiWallet";

let loader: LendingLoader | null = null;
export function getLendingLoader(): LendingLoader {
  if (!loader) loader = new LendingLoader({ io: rpcLendingIo() });
  return loader;
}

const EMPTY: Record<string, VenueState<LendingWallet>> = {};

export function useLending(addresses: string[], enabled = true) {
  const l = getLendingLoader();
  const state = useSyncExternalStore(l.subscribe, l.getSnapshot, () => EMPTY);
  const key = addresses.join(",");

  useEffect(() => {
    if (enabled) l.setWallets(addresses);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled]);

  useEffect(() => {
    if (!enabled) return;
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

  const retry = useCallback((a: string) => void l.retry(a), [l]);
  return { state, retry, lastCalls: l.lastCalls };
}

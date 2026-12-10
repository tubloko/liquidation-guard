"use client";
// Binds the per-wallet lending loader (lib/lending/loader.ts) to React, like useMultiWallet does for perps: one loader
// per tab (the cache survives page changes), a refresh every 20 s while the tab is visible (never more often than
// the perps positions), immediate load of wallets added to the list. Reads go through lib/rpc/client.ts: the user's
// own RPC first, then /api/rpc. The loader and the decoders it uses are loaded with import() once the cockpit has
// wallets to read, so they are not part of the page's first load.
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { LendingLoader } from "@/lib/lending/loader";
import type { VenueState } from "@/lib/multi/loader";
import type { LendingWallet } from "@kroklabs/core/lending/wallet";
import { POSITIONS_MS } from "./useMultiWallet";

let loader: Promise<LendingLoader> | null = null;
export function getLendingLoader(): Promise<LendingLoader> {
  if (!loader)
    loader = Promise.all([import("@/lib/lending/loader"), import("@/lib/lending/io")]).then(([L, io]) => new L.LendingLoader({ io: io.rpcLendingIo() }));
  return loader;
}

const EMPTY: Record<string, VenueState<LendingWallet>> = {};
const NO_CALLS = { gpa: 0, tok: 0, gma: 0, wallets: 0 } as LendingLoader["lastCalls"];
const noSubscribe = () => () => {};
const emptySnapshot = () => EMPTY;

export function useLending(addresses: string[], enabled = true) {
  const [l, setL] = useState<LendingLoader | null>(null);
  useEffect(() => {
    if (!enabled || l) return;
    let live = true;
    void getLendingLoader().then((x) => live && setL(x));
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

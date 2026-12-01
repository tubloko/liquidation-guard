"use client";
// Binds the combined-cockpit loader (lib/multi/loader.ts) to React: one loader per tab (cache survives page changes),
// refresh every 20 s while the tab is visible, immediate load of wallets added to the list.
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { getMultipleAccounts } from "@/lib/rpc/client";
import { readJupiterWalletApi } from "@/lib/jupiter/positions";
import { fetchFundingHourly, fetchPhoenixAccount } from "@/lib/phoenix/client";
import { MultiWalletLoader, type WalletState } from "@/lib/multi/loader";
import { RateQueue } from "@/lib/multi/queue";

export const POSITIONS_MS = 20_000;

let loader: MultiWalletLoader | null = null;
export function getLoader(): MultiWalletLoader {
  if (!loader) {
    const queue = new RateQueue({ minGapMs: 1000, maxRetries: 4, baseBackoffMs: 2000 });
    loader = new MultiWalletLoader({
      gma: (keys, signal) => getMultipleAccounts(keys, { signal }),
      jupiterApi: (owner, signal) => readJupiterWalletApi(owner, signal),
      phoenix: (owner, signal) => fetchPhoenixAccount(owner, { signal, retries: 0 }),
      funding: (owner, signal) => fetchFundingHourly(owner, signal, 0),
      queue,
    });
  }
  return loader;
}

const EMPTY: Record<string, WalletState> = {};

export function useMultiWallet(addresses: string[], enabled = true) {
  const l = getLoader();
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
    const onVis = () => document.visibilityState === "visible" && void l.refresh();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [l, enabled]);

  const retry = useCallback((a: string) => void l.retry(a), [l]);
  const refreshOne = useCallback((a: string) => void l.refresh([a]), [l]);
  return { state, retry, refreshOne };
}

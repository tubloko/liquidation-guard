"use client";
// React binding of the watchlist: localStorage only (never sent anywhere), one shared value per tab, synced across tabs.
import { useCallback, useEffect, useState } from "react";
import { addWallets, parseWatchlist, removeWallet, updateWallet, WATCHLIST_KEY } from "@/lib/watchlist/store";
import type { WatchedWallet } from "@/lib/watchlist/types";
import { createLocalStore, useLocalStore } from "./localStore";

const EMPTY: WatchedWallet[] = [];
export const watchlistStore = createLocalStore<WatchedWallet[]>(WATCHLIST_KEY, parseWatchlist, EMPTY);

export interface Watchlist {
  wallets: WatchedWallet[];
  /** False until localStorage was read (avoid flashing an empty list). */
  loaded: boolean;
  add: (addresses: string[]) => void;
  remove: (address: string) => void;
  update: (address: string, patch: Partial<Pick<WatchedWallet, "label" | "color" | "group">>) => void;
  has: (address: string) => boolean;
}

export function useWatchlist(): Watchlist {
  const wallets = useLocalStore(watchlistStore, EMPTY);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => setLoaded(true), []);
  return {
    wallets,
    loaded,
    add: useCallback((a: string[]) => watchlistStore.set((l) => addWallets(l, a)), []),
    remove: useCallback((a: string) => watchlistStore.set((l) => removeWallet(l, a)), []),
    update: useCallback((a, patch) => watchlistStore.set((l) => updateWallet(l, a, patch)), []),
    has: useCallback((a: string) => wallets.some((w) => w.address === a), [wallets]),
  };
}

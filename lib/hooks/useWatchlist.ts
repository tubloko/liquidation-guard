"use client";
// React binding of the watchlist: localStorage only (never sent anywhere), synced across tabs.
import { useCallback, useEffect, useState } from "react";
import { addWallets, parseWatchlist, removeWallet, updateWallet, WATCHLIST_KEY } from "@/lib/watchlist/store";
import type { WatchedWallet } from "@/lib/watchlist/types";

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
  const [wallets, setWallets] = useState<WatchedWallet[]>([]);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    const read = () => {
      try {
        setWallets(parseWatchlist(localStorage.getItem(WATCHLIST_KEY)));
      } catch {}
    };
    read();
    setLoaded(true);
    const onStorage = (e: StorageEvent) => e.key === WATCHLIST_KEY && read();
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  const commit = useCallback((fn: (l: WatchedWallet[]) => WatchedWallet[]) => {
    setWallets((prev) => {
      const next = fn(prev);
      try {
        localStorage.setItem(WATCHLIST_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  }, []);
  return {
    wallets,
    loaded,
    add: useCallback((a: string[]) => commit((l) => addWallets(l, a)), [commit]),
    remove: useCallback((a: string) => commit((l) => removeWallet(l, a)), [commit]),
    update: useCallback((a, patch) => commit((l) => updateWallet(l, a, patch)), [commit]),
    has: useCallback((a: string) => wallets.some((w) => w.address === a), [wallets]),
  };
}

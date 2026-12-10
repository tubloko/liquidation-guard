"use client";
// React binding of the EVM wallet store (lib/wallet/evm.ts). Discovery starts on first use; every account the live
// wallet exposes becomes "mine" and joins the watchlist, like the Solana MineRecorder (lib/hooks/useMine.ts).
import { useEffect, useSyncExternalStore } from "react";
import { discoverEvm, evmSnapshot, evmSubscribe, onEvmAccount, type EvmState } from "@/lib/wallet/evm";
import { recordConnection } from "@/lib/watchlist/access";
import { addWallets } from "@/lib/watchlist/store";
import { mineStore } from "./useMine";
import { watchlistStore } from "./useWatchlist";

const SERVER: EvmState = { wallets: [], active: null, connecting: false, error: null };
let recording = false;

export function useEvmWallet(enabled = true): EvmState {
  useEffect(() => {
    if (!enabled) return;
    discoverEvm();
    if (recording) return;
    recording = true;
    onEvmAccount((address, name) => {
      mineStore.set((m) => recordConnection(m, address, name));
      watchlistStore.set((l) => addWallets(l, [address]));
    });
  }, [enabled]);
  return useSyncExternalStore(evmSubscribe, evmSnapshot, () => SERVER);
}

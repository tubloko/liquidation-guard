"use client";
// "Mine" wallets: accounts the wallet adapter exposed in this browser at least once (see lib/watchlist/access.ts).
// <MineRecorder/> (mounted once in WalletProvider) records every connect and account switch, and puts the account
// in the watchlist. No signMessage, nothing sent anywhere: localStorage only.
import { useEffect } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { MINE_KEY, parseMine, recordConnection, type MineMap } from "@/lib/watchlist/access";
import { addWallets } from "@/lib/watchlist/store";
import { createLocalStore, useLocalStore } from "./localStore";
import { watchlistStore } from "./useWatchlist";

const EMPTY: MineMap = {};
export const mineStore = createLocalStore<MineMap>(MINE_KEY, parseMine, EMPTY);

export const useMine = (): MineMap => useLocalStore(mineStore, EMPTY);

export function MineRecorder() {
  const { publicKey, wallet, connected } = useWallet();
  const address = connected ? publicKey?.toBase58() : undefined;
  const via = wallet?.adapter.name;
  useEffect(() => {
    if (!address) return;
    mineStore.set((m) => recordConnection(m, address, via));
    watchlistStore.set((l) => addWallets(l, [address]));
  }, [address, via]);
  return null;
}

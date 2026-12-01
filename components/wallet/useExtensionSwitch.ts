"use client";
// Switching between installed wallet extensions. @solana/wallet-adapter-react holds ONE selected adapter and one
// connection at a time, so "several extensions at once" is done as a switch: disconnect the live one, select the
// other, connect it (public key only). Accounts seen this way become "mine" (MineRecorder).
import { useCallback, useEffect, useRef, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { WalletReadyState, type WalletName } from "@solana/wallet-adapter-base";

export function useExtensionSwitch() {
  const { wallets, wallet, select, connect, disconnect, connected, connecting } = useWallet();
  const pending = useRef<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const installed = wallets
    .filter((w) => w.readyState === WalletReadyState.Installed || w.readyState === WalletReadyState.Loadable)
    .map((w) => ({ name: w.adapter.name as string, icon: w.adapter.icon }));

  useEffect(() => {
    if (!pending.current || !wallet || wallet.adapter.name !== pending.current || connected || connecting) return;
    pending.current = null;
    connect().catch((e: unknown) => setError(e instanceof Error ? e.message : "Connection was rejected"));
  }, [wallet, connected, connecting, connect]);

  const use = useCallback(
    async (name: string) => {
      setError(null);
      if (wallet?.adapter.name === name && connected) return;
      pending.current = name;
      if (connected) await disconnect().catch(() => {});
      select(name as WalletName);
    },
    [wallet, connected, disconnect, select],
  );

  return { installed, use, activeVia: connected ? (wallet?.adapter.name as string | undefined) : undefined, error };
}

"use client";
// Wallet Standard auto-detection (Solflare, Phantom, ...). Read-only use: connect asks for the public key only;
// the app never calls signMessage / signTransaction in this version. Connection goes through /api/rpc.
import { useMemo, type ReactNode } from "react";
import { ConnectionProvider, WalletProvider as AdapterWalletProvider } from "@solana/wallet-adapter-react";

export default function WalletProvider({ children }: { children: ReactNode }) {
  const endpoint = useMemo(
    () => (typeof window === "undefined" ? "https://api.mainnet-beta.solana.com" : `${window.location.origin}/api/rpc`),
    [],
  );
  const wallets = useMemo(() => [], []);
  return (
    <ConnectionProvider endpoint={endpoint}>
      <AdapterWalletProvider wallets={wallets} autoConnect={false}>
        {children}
      </AdapterWalletProvider>
    </ConnectionProvider>
  );
}

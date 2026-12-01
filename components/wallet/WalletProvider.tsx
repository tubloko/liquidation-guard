"use client";
// Wallet Standard auto-detection (Solflare, Phantom, ...). Connect asks for the public key only. The only signature
// the app ever requests is wallet.sendTransaction for the add-collateral transaction (components/collateral), after
// the guard and a simulation passed. Never signMessage / signAllTransactions. Connection goes through /api/rpc.
// Note: on http://localhost the wallet-standard adapter maps the endpoint to the localnet chain, so signing only
// works on the deployed site; preview and simulation work everywhere.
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

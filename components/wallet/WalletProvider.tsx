"use client";
// Wallet Standard auto-detection (Solflare, Phantom, ...). Connect asks for the public key only. The only signature
// the app ever requests is wallet.sendTransaction for the add-collateral transaction (components/collateral), after
// the guard and a simulation passed. Never signMessage / signAllTransactions. Connection goes through /api/rpc, or
// straight to the user's own RPC when one is saved in this browser (settings; localStorage only).
// <MineRecorder/> remembers every account the adapter exposes here as "mine" (no signature) and watches it.
// Note: on http://localhost the wallet-standard adapter maps the endpoint to the localnet chain, so signing only
// works on the deployed site; preview and simulation work everywhere.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ConnectionProvider, WalletProvider as AdapterWalletProvider } from "@solana/wallet-adapter-react";
import { loadCustomRpc } from "@/lib/settings/rpc";
import { MineRecorder } from "@/lib/hooks/useMine";

export default function WalletProvider({ children }: { children: ReactNode }) {
  const [custom, setCustom] = useState<string | null>(null);
  useEffect(() => {
    const read = () => setCustom(loadCustomRpc());
    read();
    window.addEventListener("lg:rpc", read);
    return () => window.removeEventListener("lg:rpc", read);
  }, []);
  const endpoint = useMemo(
    () => custom ?? (typeof window === "undefined" ? "https://api.mainnet-beta.solana.com" : `${window.location.origin}/api/rpc`),
    [custom],
  );
  const wallets = useMemo(() => [], []);
  return (
    <ConnectionProvider endpoint={endpoint}>
      <AdapterWalletProvider wallets={wallets} autoConnect={false}>
        <MineRecorder />
        {children}
      </AdapterWalletProvider>
    </ConnectionProvider>
  );
}

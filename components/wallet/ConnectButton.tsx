"use client";
// Own connect control (no wallet-adapter-react-ui) so the design pass owns it. Solflare listed first, Phantom second.
// Connecting requests the public key only; then we open that wallet's cockpit.
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useWallet } from "@solana/wallet-adapter-react";
import { WalletReadyState, type WalletName } from "@solana/wallet-adapter-base";
import { shortAddr } from "@/lib/format";

const ORDER = ["Solflare", "Phantom"];
const rank = (n: string) => (ORDER.indexOf(n) === -1 ? ORDER.length : ORDER.indexOf(n));

export default function ConnectButton({ navigate = true }: { navigate?: boolean }) {
  const { wallets, wallet, select, connect, disconnect, connected, connecting, publicKey } = useWallet();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);

  const detected = wallets
    .filter((w) => w.readyState === WalletReadyState.Installed || w.readyState === WalletReadyState.Loadable)
    .sort((a, b) => rank(a.adapter.name) - rank(b.adapter.name));

  // select() is applied on the next render; connect once the chosen adapter is active.
  useEffect(() => {
    if (!pending.current || !wallet || connected || connecting) return;
    pending.current = false;
    connect().catch((e: unknown) => setError(e instanceof Error ? e.message : "Connection was rejected"));
  }, [wallet, connected, connecting, connect]);

  useEffect(() => {
    if (connected && publicKey && navigate) router.push(`/w/${publicKey.toBase58()}`);
  }, [connected, publicKey, navigate, router]);

  if (connected && publicKey) {
    return (
      <div className="flex items-center gap-2 text-sm">
        <span className="num rounded border border-[var(--border)] px-2 py-1">{shortAddr(publicKey.toBase58())}</span>
        <button className="rounded border border-[var(--border)] px-2 py-1 hover:bg-[var(--surface)]" onClick={() => void disconnect()}>
          Disconnect
        </button>
      </div>
    );
  }

  return (
    <div className="relative text-sm">
      <button
        className="rounded bg-[var(--accent)] px-3 py-2 font-medium text-white disabled:opacity-60"
        onClick={() => setOpen((o) => !o)}
        disabled={connecting}
        aria-expanded={open}
      >
        {connecting ? "Connecting…" : "Connect wallet"}
      </button>
      {open && (
        <div className="absolute right-0 z-10 mt-2 w-64 rounded border border-[var(--border)] bg-[var(--bg)] p-2 shadow-lg">
          <p className="px-2 pb-2 text-xs text-[var(--muted)]">Shares your public key only. Nothing is signed on connect.</p>
          {detected.length === 0 && (
            <p className="px-2 py-1 text-[var(--muted)]">No wallet found. Install Solflare or Phantom, or paste an address.</p>
          )}
          {detected.map((w) => (
            <button
              key={w.adapter.name}
              className="flex w-full items-center gap-2 rounded px-2 py-2 text-left hover:bg-[var(--surface)]"
              onClick={() => {
                setError(null);
                setOpen(false);
                pending.current = true;
                select(w.adapter.name as WalletName);
              }}
            >
              {w.adapter.icon && <img src={w.adapter.icon} alt="" width={20} height={20} />}
              {w.adapter.name}
            </button>
          ))}
        </div>
      )}
      {error && <p className="mt-1 text-xs text-[var(--liquidated)]">{error}</p>}
    </div>
  );
}

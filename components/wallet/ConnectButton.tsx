"use client";
// Own connect control (no wallet-adapter-react-ui) so the design pass owns it. Solflare listed first, Phantom second.
// Connecting requests the public key only; then (navigate) we open that wallet's cockpit. Only a connect started
// from this button navigates: an account switch inside the extension never moves the page.
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useWallet } from "@solana/wallet-adapter-react";
import { WalletReadyState, type WalletName } from "@solana/wallet-adapter-base";
import { shortAddr } from "@/lib/format";
import { Lock, Spinner, Wallet } from "@/components/ui/icons";
import { isMobileBrowser, walletBrowseLinks, type WalletBrowseLink } from "@/lib/wallet/deeplink";

const ORDER = ["Solflare", "Phantom"];
const rank = (n: string) => (ORDER.indexOf(n) === -1 ? ORDER.length : ORDER.indexOf(n));

interface Props {
  navigate?: boolean;
  /** Button text when disconnected (default "Connect wallet"; e.g. "Connect this wallet to act"). */
  label?: string;
  /** Shorter text below 640 px. */
  shortLabel?: string;
  variant?: "primary" | "default";
  /** Menu alignment. */
  align?: "left" | "right";
  className?: string;
  /** Small button (inside a wallet block). */
  small?: boolean;
}

export default function ConnectButton({ navigate = true, label = "Connect wallet", shortLabel = "Connect", variant = "primary", align = "right", className = "", small = false }: Props) {
  const { wallets, wallet, select, connect, disconnect, connected, connecting, publicKey } = useWallet();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);
  const goAfterConnect = useRef(false);
  const root = useRef<HTMLDivElement>(null);

  // Phone browser without an injected wallet: offer "Open in Phantom / Solflare" (their in-app browsers).
  const [mobile, setMobile] = useState(false);
  const [browseLinks, setBrowseLinks] = useState<WalletBrowseLink[]>([]);
  useEffect(() => {
    if (!open) return;
    setMobile(isMobileBrowser(navigator.userAgent, navigator.maxTouchPoints));
    setBrowseLinks(walletBrowseLinks(window.location.href));
  }, [open]);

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
    if (!connected || !publicKey || !goAfterConnect.current) return;
    goAfterConnect.current = false;
    if (navigate) router.push(`/w/${publicKey.toBase58()}`);
  }, [connected, publicKey, navigate, router]);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  if (connected && publicKey) {
    return (
      <div className={`flex items-center gap-1.5 text-sm ${className}`}>
        <span className="btn btn-sm pointer-events-none gap-2" title={publicKey.toBase58()}>
          <span className="live-dot" data-live="true" />
          {wallet?.adapter.icon && <img src={wallet.adapter.icon} alt="" width={14} height={14} />}
          <span className="num">{shortAddr(publicKey.toBase58())}</span>
        </span>
        <button className="btn btn-ghost btn-sm" onClick={() => void disconnect()}>
          Disconnect
        </button>
      </div>
    );
  }

  return (
    <div ref={root} className={`relative text-sm ${className}`}>
      <button
        className={`btn ${variant === "primary" ? "btn-primary" : ""} ${small ? "btn-sm" : ""}`}
        onClick={() => setOpen((o) => !o)}
        disabled={connecting}
        aria-expanded={open}
        aria-haspopup="menu"
      >
        {connecting ? <Spinner size={15} /> : <Wallet size={15} />}
        {connecting ? (
          "Connecting…"
        ) : (
          <>
            <span className="sm:hidden">{shortLabel}</span>
            <span className="hidden sm:inline">{label}</span>
          </>
        )}
      </button>
      {open && (
        <div role="menu" className={`card fade-in absolute z-40 mt-2 w-72 p-2 ${align === "right" ? "right-0" : "left-0"}`}>
          <p className="flex items-start gap-2 px-2 pb-2 pt-1 text-xs leading-relaxed text-muted">
            <Lock size={14} className="mt-0.5 shrink-0 text-safe" />
            Shares your public key only. Nothing is signed on connect.
          </p>
          {detected.length === 0 && (mobile ? (
            <div className="rounded-lg bg-surface-2 px-3 py-3 text-[13px] leading-relaxed text-muted">
              <p>Phone browsers have no wallet extensions. Open this page in your wallet app&apos;s browser to connect and sign:</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {browseLinks.map((l) => (
                  <a key={l.name} className="btn btn-sm" href={l.href} rel="noreferrer">
                    Open in {l.name}
                  </a>
                ))}
              </div>
              <p className="mt-2 text-xs text-faint">Other wallet app: copy this page&apos;s address into its built-in browser. Watching works here without connecting.</p>
            </div>
          ) : (
            <p className="rounded-lg bg-surface-2 px-3 py-3 text-[13px] leading-relaxed text-muted">
              No wallet extension found. Install Solflare or Phantom, or paste any address on the home page to look without connecting.
            </p>
          ))}
          {detected.map((w) => (
            <button
              key={w.adapter.name}
              role="menuitem"
              className="flex min-h-11 w-full items-center gap-3 rounded-lg px-2 text-left font-medium hover:bg-surface-2"
              onClick={() => {
                setError(null);
                setOpen(false);
                pending.current = true;
                goAfterConnect.current = true;
                select(w.adapter.name as WalletName);
              }}
            >
              {w.adapter.icon && <img src={w.adapter.icon} alt="" width={22} height={22} className="rounded" />}
              {w.adapter.name}
              <span className="ml-auto text-xs font-normal text-faint">detected</span>
            </button>
          ))}
        </div>
      )}
      {error && (
        <p role="alert" className="absolute right-0 mt-1 w-64 rounded-lg border border-line bg-raised p-2 text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

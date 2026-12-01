"use client";
// One wallet's block in the combined cockpit: a collapsible header with the wallet's numbers and, right there, what
// the user can do with it (act / switch to sign / connect to act), then its positions (children). Each wallet loads
// on its own: the body shows a skeleton, an error with retry, or "no positions" without blocking the other wallets.
import { useState } from "react";
import type { WalletSummary, WalletTag } from "@/lib/watchlist/types";
import { fmtAge, fmtPct, fmtUsd, shortAddr } from "@/lib/format";
import { Alert, Bell, Chevron, Reset, Spinner, Swap } from "@/components/ui/icons";
import { AccessBadge, WalletDot, walletName } from "@/components/watchlist/WalletChip";
import { ConnectToAct } from "@/components/wallet/WalletPrompts";

interface Props {
  wallet: WalletTag;
  summary: WalletSummary;
  children?: React.ReactNode;
  defaultOpen?: boolean;
  /** watch-only: connect the owner wallet (a simple button). */
  onConnect?: () => void;
  /** watch-only: a ready-made connect control instead of `onConnect` (e.g. the wallet menu). */
  connectSlot?: React.ReactNode;
  /** Shown at the top of the open block (e.g. the "switch to this account" prompt). */
  notice?: React.ReactNode;
  /** Shown under the positions (e.g. this wallet's alert settings). */
  footer?: React.ReactNode;
  /** mine but not active: ask the extension to switch to it. */
  onSwitch?: () => void;
  /** Open the alert control scoped to this wallet. */
  onAlert?: () => void;
  onRetry?: () => void;
}

export default function WalletGroup({ wallet, summary: s, children, defaultOpen = true, onConnect, connectSlot, notice, footer, onSwitch, onAlert, onRetry }: Props) {
  const [open, setOpen] = useState(defaultOpen);
  const known = s.closest === null || s.closest === undefined ? undefined : s.closest <= 0 ? "liquidated" : s.closest < 0.05 ? "danger" : s.closest < 0.1 ? "watch" : "safe";
  // Fail closed: a wallet with any unknown row is never shown as safe.
  const level = s.unknown && (!known || known === "safe") ? "unknown" : known;
  // Skeleton only while nothing at all arrived: once one venue answered its rows show (the other is "pending").
  const busy = (s.load === "loading" || s.load === "queued") && s.positions === undefined;
  return (
    <section className="card overflow-hidden" aria-label={`Wallet ${walletName(wallet)}`} data-load={s.load}>
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-3 sm:px-4">
        <button className="flex min-w-0 items-center gap-2.5 text-left" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          <Chevron size={16} className={`shrink-0 text-muted transition-transform ${open ? "" : "-rotate-90"}`} />
          <WalletDot color={wallet.color} size={10} />
          <span className="min-w-0">
            <span className={`block truncate text-[15px] font-semibold tracking-tight ${wallet.label ? "" : "num"}`}>{walletName(wallet)}</span>
            {wallet.label && <span className="num block text-[11px] text-faint">{shortAddr(wallet.address)}</span>}
          </span>
        </button>
        <AccessBadge access={wallet.access} via={wallet.via} />

        <dl className="num order-last flex w-full items-center gap-x-5 text-[13px] sm:order-none sm:ml-2 sm:w-auto">
          {busy ? (
            <span className="skeleton h-4 w-48" aria-label="Loading this wallet" />
          ) : s.load === "error" ? null : (
            <>
              <div>
                <dt className="font-sans text-[10px] uppercase tracking-wider text-faint">Positions</dt>
                <dd>{s.positions ?? 0}</dd>
              </div>
              <div>
                <dt className="font-sans text-[10px] uppercase tracking-wider text-faint">Size</dt>
                <dd>{fmtUsd(s.sizeUsd ?? 0, { compact: true })}</dd>
              </div>
              <div data-level={level}>
                <dt className="font-sans text-[10px] uppercase tracking-wider text-faint">Closest</dt>
                <dd className="lvl-text font-semibold">{fmtPct(s.closest ?? null)}</dd>
              </div>
              <div>
                <dt className="font-sans text-[10px] uppercase tracking-wider text-faint">Burn / h</dt>
                <dd>{s.burnPerHourUsd === null || s.burnPerHourUsd === undefined ? "—" : fmtUsd(s.burnPerHourUsd, { sign: true })}</dd>
              </div>
            </>
          )}
        </dl>

        <div className="ml-auto flex items-center gap-1.5">
          {s.pending && (
            <span className="badge" data-level="unknown" role="status">
              <Spinner size={11} /> {s.pending} loading
            </span>
          )}
          {s.load === "stale" && (
            <span className="badge" data-level="watch" title={s.error}>
              <Alert size={12} /> {s.error?.startsWith("Phoenix") && !s.error.includes("Jupiter") ? "Phoenix failed" : s.error?.startsWith("Jupiter") && !s.error.includes("Phoenix") ? "Jupiter failed" : "partly failed"}
              {s.updatedAt ? ` · ${fmtAge(Date.now() - s.updatedAt)} old` : ""}
            </span>
          )}
          {s.load === "stale" && onRetry && (
            <button className="btn btn-sm btn-ghost btn-icon !w-[30px]" onClick={onRetry} aria-label="Retry this wallet" title={s.error}>
              <Reset size={13} />
            </button>
          )}
          {wallet.access === "watch" && (connectSlot ?? (onConnect && <ConnectToAct onConnect={onConnect} small />))}
          {wallet.access === "mine" && onSwitch && (
            <button className="btn btn-sm" onClick={onSwitch} title={`Ask ${wallet.via ?? "the wallet"} to switch to this account`}>
              <Swap size={13} /> Switch to sign
            </button>
          )}
          {onAlert && (
            <button className="btn btn-sm btn-icon !w-[30px]" onClick={onAlert} aria-label={`Alerts for ${walletName(wallet)}`} title="Alerts for this wallet">
              <Bell size={14} />
            </button>
          )}
        </div>
      </header>

      {open && (
        <div className="flex flex-col gap-2 border-t border-line bg-bg/40 p-2 sm:p-3">
          {notice}
          {busy ? (
            <div className="flex flex-col gap-2" role="status">
              <span className="sr-only">Loading {walletName(wallet)}…</span>
              <div className="skeleton h-14" />
              <div className="skeleton h-14 opacity-60" />
            </div>
          ) : s.load === "error" ? (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg px-2 py-3 text-sm">
              <span className="flex items-center gap-2 text-danger">
                <Alert size={15} /> This wallet could not be read{s.error ? `: ${s.error}` : "."}
              </span>
              {onRetry && (
                <button className="btn btn-sm" onClick={onRetry}>
                  <Reset size={13} /> Try again
                </button>
              )}
            </div>
          ) : !s.positions ? (
            <p className="px-2 py-3 text-sm text-muted">No open Jupiter Perps or Phoenix positions{s.pending ? ` on the venues read so far (${s.pending} still loading)` : ""}.</p>
          ) : (
            children
          )}
          {footer}
        </div>
      )}
    </section>
  );
}

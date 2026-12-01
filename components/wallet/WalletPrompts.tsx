"use client";
// Prompts for owning several wallets. A browser wallet extension exposes ONE active account to a site at a time and
// only that account can sign, so the UI makes the three states explicit and never shows a dead control:
//   Active     -> act now.
//   Verified   -> <SwitchPrompt>: "Switch to <label> in Phantom"; the flow continues by itself when the extension
//                 reports the new account (accountChanged). Nothing is reloaded or re-entered.
//   Watch-only -> <ConnectToAct>: connect the owner wallet (public key only).
// <VerifyPrompt> proves a connected wallet is yours once with a free message signature (no transaction, no fee).
// Presentation only: the parent passes state and callbacks.
import type { WalletTag } from "@/lib/watchlist/types";
import { shortAddr } from "@/lib/format";
import { Alert, CheckCircle, Lock, Plus, Shield, Spinner, Swap, Wallet } from "@/components/ui/icons";
import { WalletDot, walletName } from "@/components/watchlist/WalletChip";

export type SwitchState = "waiting" | "wrong-account" | "switched";

export function SwitchPrompt({ wallet, state = "waiting", currentAddress, onCancel }: {
  wallet: Pick<WalletTag, "address" | "label" | "color" | "via">;
  state?: SwitchState;
  /** The account the extension currently exposes (shown when it is not the one we need). */
  currentAddress?: string;
  onCancel?: () => void;
}) {
  const via = wallet.via ?? "your wallet";
  return (
    <div role="status" data-level={state === "switched" ? "safe" : "watch"} className="flex items-start gap-3 rounded-xl border p-3.5"
      style={{ borderColor: "color-mix(in srgb, var(--lvl) 40%, transparent)", background: "color-mix(in srgb, var(--lvl) 8%, transparent)" }}>
      <span className="lvl-text mt-0.5 shrink-0">{state === "switched" ? <CheckCircle size={20} /> : <Swap size={20} />}</span>
      <div className="min-w-0 flex-1 text-sm">
        {state === "switched" ? (
          <p className="font-semibold">Switched. Continuing…</p>
        ) : (
          <>
            <p className="flex flex-wrap items-center gap-x-1.5 font-semibold">
              Switch to <WalletDot color={wallet.color} /> <span className={wallet.label ? "" : "num"}>{walletName(wallet)}</span> in {via}
            </p>
            <p className="mt-1 text-[13px] leading-relaxed text-muted">
              Open {via} and pick this account. This step continues on its own the moment it changes: nothing to reload or re-enter.
            </p>
            {state === "wrong-account" && currentAddress && (
              <p className="mt-1.5 flex items-center gap-1.5 text-[13px] text-watch">
                <Alert size={13} /> {via} is on <span className="num">{shortAddr(currentAddress)}</span>, which does not own this position.
              </p>
            )}
            <p className="mt-2 flex items-center gap-2 text-xs text-muted">
              <Spinner size={13} /> Waiting for {via}…
            </p>
          </>
        )}
      </div>
      {onCancel && state !== "switched" && (
        <button className="btn btn-sm btn-ghost" onClick={onCancel}>
          Cancel
        </button>
      )}
    </div>
  );
}

export function VerifyPrompt({ wallet, busy = false, error, onVerify, onSkip }: {
  wallet: Pick<WalletTag, "address" | "label" | "color" | "via">;
  busy?: boolean;
  error?: string;
  onVerify: () => void;
  onSkip?: () => void;
}) {
  return (
    <div className="tile flex flex-col gap-3 p-4">
      <div className="flex items-start gap-3">
        <span className="mt-0.5 text-accent">
          <Shield size={20} />
        </span>
        <div className="min-w-0 text-sm">
          <p className="flex flex-wrap items-center gap-x-1.5 font-semibold">
            Mark <WalletDot color={wallet.color} /> <span className={wallet.label ? "" : "num"}>{walletName(wallet)}</span> as yours
          </p>
          <p className="mt-1 text-[13px] leading-relaxed text-muted">
            Sign a short text message once to prove you hold this wallet. It is free and it is <b className="text-ink">not a transaction</b>: nothing
            moves and nothing is sent to the chain. The result is remembered in this browser only.
          </p>
        </div>
      </div>
      {error && (
        <p role="alert" className="flex items-center gap-1.5 text-[13px] text-danger">
          <Alert size={13} /> {error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button className="btn btn-primary" onClick={onVerify} disabled={busy}>
          {busy ? <Spinner size={14} /> : <Lock size={14} />} {busy ? `Check ${wallet.via ?? "your wallet"}…` : "Verify with a free signature"}
        </button>
        {onSkip && (
          <button className="btn btn-ghost" onClick={onSkip} disabled={busy}>
            Keep as watch-only
          </button>
        )}
      </div>
    </div>
  );
}

/** Watch-only wallet: one clear button instead of disabled controls. */
export function ConnectToAct({ onConnect, label = "Connect this wallet to act", small = false }: { onConnect: () => void; label?: string; small?: boolean }) {
  return (
    <button className={`btn ${small ? "btn-sm" : ""}`} onClick={onConnect} title="Connect the wallet that owns these positions. Shares the public key only.">
      <Wallet size={small ? 13 : 15} /> {label}
    </button>
  );
}

export interface LiveConnection {
  /** Extension name, e.g. "Phantom". */
  name: string;
  icon?: string;
  /** The ONE account this extension exposes right now. */
  address: string;
  label?: string;
  color?: string;
  verified?: boolean;
}

/** Every extension connected right now, each with its one active account. */
export function Connections({ connections, onConnectAnother, onDisconnect }: {
  connections: LiveConnection[];
  onConnectAnother?: () => void;
  onDisconnect?: (name: string) => void;
}) {
  return (
    <section aria-label="Connected wallets" className="flex flex-wrap items-center gap-2">
      <span className="eyebrow mr-1">Live connections</span>
      {connections.length === 0 && <span className="text-xs text-muted">No wallet connected: everything is read-only.</span>}
      {connections.map((c) => (
        <span key={c.name} className="tile inline-flex h-9 items-center gap-2 pl-2 pr-1 text-[13px]" title={c.address}>
          <span className="live-dot" data-live="true" />
          {c.icon ? <img src={c.icon} alt="" width={16} height={16} className="rounded" /> : <Wallet size={14} className="text-muted" />}
          <span className="font-medium">{c.name}</span>
          <span className="flex items-center gap-1.5 text-muted">
            {c.color && <WalletDot color={c.color} />}
            <span className={c.label ? "" : "num"}>{c.label || shortAddr(c.address)}</span>
          </span>
          {c.verified && <Shield size={13} className="text-safe" aria-label="verified" />}
          {onDisconnect && (
            <button className="btn btn-ghost btn-sm !min-h-7 px-2" onClick={() => onDisconnect(c.name)}>
              Disconnect
            </button>
          )}
        </span>
      ))}
      {onConnectAnother && (
        <button className="btn btn-sm" onClick={onConnectAnother}>
          <Plus size={13} /> Connect {connections.length ? "another" : "a wallet"}
        </button>
      )}
    </section>
  );
}

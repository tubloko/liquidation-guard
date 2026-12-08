"use client";
// "Bring your own RPC" dialog: paste a Solana RPC URL, test it from the browser, keep it in this browser only.
// Presentation + local storage; the data layer reads it through lib/settings/rpc.ts (loadCustomRpc).
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { loadCustomRpc, rpcHost, saveCustomRpc, testRpc, validateRpcUrl, type RpcTest } from "@/lib/settings/rpc";
import { rpcRoute, type RpcRoute } from "@/lib/rpc/client";
import { useModal } from "@/components/ui/hooks";
import { Alert, Bolt, CheckCircle, Close, Gear, Lock, Spinner } from "@/components/ui/icons";

/** The saved own-RPC URL (or null), kept in sync with the settings dialog. */
export function useCustomRpc(): string | null {
  const [custom, setCustom] = useState<string | null>(null);
  useEffect(() => {
    const read = () => setCustom(loadCustomRpc());
    read();
    window.addEventListener("lg:rpc", read);
    window.addEventListener("storage", read);
    return () => {
      window.removeEventListener("lg:rpc", read);
      window.removeEventListener("storage", read);
    };
  }, []);
  return custom;
}

/** Whether the last read went to the own RPC, or fell back to the shared endpoint. */
function useRpcRoute(): RpcRoute {
  const [r, setR] = useState<RpcRoute>("shared");
  useEffect(() => {
    setR(rpcRoute());
    const on = (e: Event) => setR((e as CustomEvent<RpcRoute>).detail);
    window.addEventListener("lg:rpc-route", on);
    return () => window.removeEventListener("lg:rpc-route", on);
  }, []);
  return r;
}

/**
 * Small status + button that opens the dialog. `wallets` tunes the speed note. `header`: icon-only below 640 px.
 * When the own RPC failed and reads fell back to the shared endpoint, the button says so.
 */
export function RpcSettingsButton({ wallets = 1, compact = false, header = false }: { wallets?: number; compact?: boolean; header?: boolean }) {
  const [open, setOpen] = useState(false);
  const custom = useCustomRpc();
  const route = useRpcRoute();
  const fellBack = !!custom && route === "fallback";
  return (
    <>
      <button
        className={`btn btn-sm ${compact || header ? "btn-ghost" : ""}`}
        onClick={() => setOpen(true)}
        title={custom ? (fellBack ? `${rpcHost(custom)} failed: reading through the shared endpoint` : `Own RPC: ${rpcHost(custom)}`) : "RPC endpoint: shared. Use your own"}
        aria-label={header ? "RPC settings" : undefined}
      >
        {custom ? fellBack ? <Alert size={13} className="text-watch" /> : <Bolt size={13} className="text-safe" /> : <Gear size={13} />}
        <span className={header ? "hidden lg:inline" : ""}>
          {custom ? <span className="num">{rpcHost(custom)}{fellBack ? " · fallback" : ""}</span> : header ? "RPC" : "Use your own RPC"}
        </span>
      </button>
      {/* Portal: the header uses backdrop-filter, which makes it the containing block of position:fixed children,
          so a dialog rendered inside it was clipped to the header (a 56 px strip). */}
      {open && createPortal(<RpcSettings wallets={wallets} onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

export default function RpcSettings({ onClose, wallets = 1 }: { onClose: () => void; wallets?: number }) {
  const [text, setText] = useState("");
  const [saved, setSaved] = useState<string | null>(null);
  const [test, setTest] = useState<RpcTest | "running" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ctrl = useRef<AbortController | null>(null);
  useModal(onClose);
  useEffect(() => {
    const v = loadCustomRpc();
    setSaved(v);
    setText(v ?? "");
    return () => ctrl.current?.abort();
  }, []);

  const run = useCallback(async () => {
    const c = validateRpcUrl(text);
    if (!c.ok) return setError(c.error), setTest(null);
    setError(null);
    ctrl.current?.abort();
    ctrl.current = new AbortController();
    setTest("running");
    const r = await testRpc(c.url, ctrl.current.signal);
    if (!ctrl.current.signal.aborted) setTest(r);
  }, [text]);

  const save = () => {
    const c = validateRpcUrl(text);
    if (!c.ok) return setError(c.error);
    saveCustomRpc(c.url);
    setSaved(c.url);
    onClose();
  };
  const clear = () => {
    saveCustomRpc(null);
    setSaved(null);
    setText("");
    setTest(null);
  };

  return (
    <div className="fade-in fixed inset-0 z-50 flex items-end justify-center bg-black/60 backdrop-blur-sm sm:items-center sm:p-4" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-labelledby="rpc-title" className="card sheet-in max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-b-none p-5 sm:rounded-b-[var(--radius)]">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="eyebrow">Settings</p>
            <h2 id="rpc-title" className="mt-1 text-lg font-semibold tracking-tight">
              Use your own Solana RPC
            </h2>
          </div>
          <button className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close">
            <Close size={18} />
          </button>
        </div>

        <p className="mt-2 text-sm leading-relaxed text-muted">
          By default the app reads the chain through a shared free endpoint.{" "}
          {wallets > 2 ? `Loading ${wallets} wallets on it can take a few seconds. ` : "It is rate-limited, so many wallets load one after another. "}
          With your own RPC every wallet refreshes at once.
        </p>

        <label htmlFor="rpc-url" className="mt-4 block text-sm font-medium">
          RPC URL
        </label>
        <input
          id="rpc-url"
          className="field num mt-1.5 text-sm"
          placeholder="https://your-provider.example/your-key"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setError(null);
            setTest(null);
          }}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          aria-invalid={!!error}
          aria-describedby="rpc-privacy"
        />
        {error && (
          <p role="alert" className="mt-1.5 text-sm text-danger">
            {error}
          </p>
        )}

        <p id="rpc-privacy" className="mt-3 flex items-start gap-2 rounded-lg bg-surface-2 p-3 text-xs leading-relaxed text-muted">
          <Lock size={14} className="mt-0.5 shrink-0 text-safe" />
          <span>
            <b className="text-ink">Stays in your browser.</b> The URL is saved in this browser&apos;s local storage and requests go straight from your
            browser to your provider: position reads, and the simulation and sending of your own add-collateral transaction. It is never sent to our
            server, never logged and never appears in a link. If it stops answering, reads fall back to the shared endpoint and the RPC button says so.
            Your provider sees which wallets you look at.
          </span>
        </p>

        <div className="mt-3 min-h-[44px]" aria-live="polite">
          {test === "running" && (
            <p className="flex items-center gap-2 text-sm text-muted">
              <Spinner size={15} /> Asking the endpoint for the current slot…
            </p>
          )}
          {test && test !== "running" && test.ok && (
            <p className="flex flex-wrap items-center gap-2 text-sm">
              <span className="badge" data-level="safe">
                <CheckCircle size={13} /> Connected
              </span>
              <span className="num text-muted">
                answered in {test.ms} ms · slot {test.slot.toLocaleString("en-US")}
              </span>
              {test.warning && (
                <span className="flex w-full items-start gap-1.5 text-[13px] text-watch">
                  <Alert size={14} className="mt-0.5 shrink-0" /> {test.warning}
                </span>
              )}
            </p>
          )}
          {test && test !== "running" && !test.ok && (
            <p className="flex items-start gap-2 text-sm text-danger">
              <Alert size={15} className="mt-0.5 shrink-0" /> {test.error}
            </p>
          )}
          {!test && saved && (
            <p className="flex items-center gap-2 text-sm text-muted">
              <Bolt size={14} className="text-safe" /> In use: <span className="num text-ink">{rpcHost(saved)}</span>
            </p>
          )}
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button className="btn" onClick={run} disabled={!text.trim() || test === "running"}>
            Test connection
          </button>
          <button className="btn btn-primary" onClick={save} disabled={!text.trim()}>
            Save in this browser
          </button>
          {saved && (
            <button className="btn btn-ghost sm:ml-auto" onClick={clear}>
              Go back to the shared endpoint
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

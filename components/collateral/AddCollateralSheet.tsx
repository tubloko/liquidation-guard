"use client";
// B9: Add collateral to a Jupiter Perps position. amount -> live preview -> fresh read + build + guard + simulate ->
// review ("what you sign") -> sign in the connected wallet -> track the keeper fill.
// The sign button exists only when the connected wallet owns the position AND the guard and simulation passed.
// A pasted (not connected) wallet gets the preview and simulation, never the sign button.
import { useEffect, useMemo, useRef, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import type { JupiterPosition } from "@/lib/jupiter/positions";
import type { Custody } from "@/lib/jupiter/layout";
import { CUSTODIES } from "@/lib/jupiter/constants";
import { PERPS_PROGRAM_ID } from "@/lib/tx/constants";
import { SUPPORTED_COLLATERAL, formatUnits, parseAmount, prepareAddCollateral, previewAdd, sendSigned, watchRequest, type Prepared } from "@/lib/tx/flow";
import { verifySignedTransaction } from "@/lib/tx/signed";
import { isTerminal, type PostSignState } from "@/lib/tx/status";
import { clearPending, FORGET_AFTER_MS, loadPending, savePending, type PendingRequest } from "@/lib/tx/pending";
import { fmtPct, fmtPrice, fmtUsd, shortAddr } from "@/lib/format";
import ConnectButton from "../wallet/ConnectButton";
import type { WalletTag } from "@/lib/watchlist/types";
import { useTween } from "@/components/ui/hooks";
import { DistanceBar, riskLevel, SidePill } from "@/components/ui/risk";
import { riskState } from "@/lib/risk-core/types";
import { Alert, ArrowRight, Check, CheckCircle, Close, External, Eye, Lock, Shield, Spinner, XOctagon } from "@/components/ui/icons";
import { SwitchPrompt } from "../wallet/WalletPrompts";

const MAX_AGE_MS = 45_000;
const explorer = (kind: "tx" | "account", v: string) => `https://solscan.io/${kind}/${v}`;
const JUP_PERPS_UI = "https://jup.ag/perps";

interface Props {
  owner: string;
  position: JupiterPosition;
  custody: Custody;
  collateralCustody: Custody;
  mark: number;
  /** USD price of the collateral token (SOL mark, or 1 for stables). */
  collateralPrice: number;
  onClose: () => void;
  onDone: () => void;
  /**
   * Multi-wallet seam: the owner as a known wallet. When its access is "mine" (connected before, but the extension is on
   * another account) the sheet shows "Switch to <label> in <extension>" and the sign button appears by itself once
   * the extension reports the owner account; the amount and the simulation are kept.
   */
  ownerTag?: WalletTag;
  /** Mine, held by another installed extension: switch the adapter to it (the amount and the simulation are kept). */
  onSwitchWallet?: () => void;
}

/** Prepared + the "liquidation price moves to" figure computed from the prepared amount (not the live input). */
type Ready = Prepared & { liqAfter: number | null };
type Phase =
  | { k: "edit" }
  | { k: "preparing" }
  | { k: "ready"; p: Ready }
  | { k: "error"; msg: string }
  | { k: "signing"; p: Ready }
  // After the signed bytes were verified: tracked from chain data until a terminal state (lib/tx/status.ts).
  | { k: "tracking"; rec: PendingRequest; st: PostSignState | null; p?: Ready };

export default function AddCollateralSheet({ owner, position, custody, collateralCustody, mark, collateralPrice, onClose, onDone, ownerTag, onSwitchWallet }: Props) {
  // signTransaction only: the app broadcasts the signed bytes itself after checking them (never signAndSend).
  const { publicKey, connected, signTransaction, wallet } = useWallet();
  const col = SUPPORTED_COLLATERAL[collateralCustody.mint];
  const [text, setText] = useState("");
  const [phase, setPhase] = useState<Phase>({ k: "edit" });
  const [now, setNow] = useState(Date.now());
  const ctrl = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const isOwner = connected && publicKey?.toBase58() === owner;
  // Set while the footer asks to switch accounts; when the adapter then reports the owner, the sign button appears
  // in place with a short "switched" note (nothing re-entered).
  const [waitedForSwitch, setWaitedForSwitch] = useState(false);
  const mustSwitch = !isOwner && ownerTag?.access === "mine";
  useEffect(() => {
    if (mustSwitch) setWaitedForSwitch(true);
  }, [mustSwitch]);

  useEffect(() => {
    input.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && phase.k !== "signing" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, phase.k]);
  useEffect(() => () => ctrl.current?.abort(), []);

  // Watches a signed request; `send` only for a broadcast started in this sheet. Closing the sheet stops watching,
  // never the broadcast; the stored record brings the status back when the sheet is opened again.
  const watch = (rec: PendingRequest, send?: Promise<unknown>, p?: Ready) => {
    ctrl.current?.abort();
    const c = new AbortController();
    ctrl.current = c;
    setPhase({ k: "tracking", rec, st: null, p });
    void watchRequest({
      rec, send, signal: c.signal,
      onState: (st) => {
        if (c.signal.aborted) return;
        setPhase({ k: "tracking", rec, st, p });
        if (st.k === "filled") onDone();
      },
    }).catch(() => {});
  };
  // Idempotency: an unresolved request for this position (from this or an earlier visit) blocks a new deposit.
  useEffect(() => {
    const rec = loadPending(position.pubkey);
    if (rec) watch(rec);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [position.pubkey]);
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);
  useEffect(() => {
    if (phase.k !== "ready") return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [phase.k]);

  const amount = col ? parseAmount(text, col.decimals) : null;
  const preview = useMemo(() => {
    if (!position.core || !amount || amount <= 0n) return null;
    try {
      return previewAdd({ core: position.core, custody, collateralCustody }, amount, col!.decimals, collateralPrice, mark, Math.floor(Date.now() / 1000));
    } catch {
      return null;
    }
  }, [position.core, amount, custody, collateralCustody, col, collateralPrice, mark]);

  const prepare = async () => {
    if (!amount) return;
    const pending = loadPending(position.pubkey);
    if (pending) return watch(pending);
    ctrl.current?.abort();
    ctrl.current = new AbortController();
    setPhase({ k: "preparing" });
    try {
      const { fresh, prepared } = await prepareAddCollateral({
        position: position.pubkey, custody: CUSTODIES[position.market], collateralCustody: CUSTODIES[position.collateral],
        wallet: owner, amount, mark, signal: ctrl.current.signal,
      });
      let liqAfter: number | null = null;
      try {
        liqAfter = previewAdd(fresh, prepared.guard.params.collateralTokenDelta, col!.decimals, collateralPrice, mark, Math.floor(Date.now() / 1000)).liqAfter;
      } catch {}
      setNow(Date.now());
      setPhase({ k: "ready", p: { ...prepared, liqAfter } });
    } catch (e) {
      if (!ctrl.current.signal.aborted) setPhase({ k: "error", msg: e instanceof Error ? e.message : String(e) });
    }
  };

  const sign = async (p: Ready) => {
    if (!isOwner || !p.sim.ok || Date.now() - p.preparedAt > MAX_AGE_MS) return;
    if (loadPending(position.pubkey)) return watch(loadPending(position.pubkey)!);
    if (!signTransaction) {
      setPhase({ k: "error", msg: `${wallet?.adapter.name ?? "This wallet"} only offers sign-and-send, where the wallet may change the transaction and broadcast it itself. This app only sends transactions it can check after signing, so it does not ask this wallet to sign. Nothing was sent.` });
      return;
    }
    setPhase({ k: "signing", p });
    let signed: Uint8Array;
    try {
      signed = (await signTransaction(p.tx)).serialize();
    } catch (e) {
      // signTransaction only returns bytes; this app never broadcast anything, and the wallet was not asked to.
      setPhase({ k: "error", msg: `Wallet: ${e instanceof Error ? e.message : String(e)}. Nothing was sent by this app.` });
      return;
    }
    let v;
    try {
      v = verifySignedTransaction(signed, p.guard.message.bytes, p.intent);
    } catch (e) {
      setPhase({ k: "error", msg: e instanceof Error ? e.message : String(e) });
      return;
    }
    const rec: PendingRequest = {
      v: 1, position: position.pubkey, owner, signature: v.signature, positionRequest: p.guard.positionRequest, positionRequestAta: p.guard.positionRequestAta,
      lastValidBlockHeight: p.lastValidBlockHeight, collateralBefore: p.collateralUsdBefore.toString(),
      amount: `${formatUnits(p.guard.params.collateralTokenDelta, col!.decimals)} ${col!.symbol}`, createdAt: Date.now(),
    };
    // Stored before broadcasting: without it a reload could not stop a second deposit while this one may land.
    if (!savePending(rec)) {
      setPhase({ k: "error", msg: "This browser blocks local storage, so the app cannot remember the request across a reload and cannot guarantee it will not send a second one. Nothing was sent." });
      return;
    }
    watch(rec, sendSigned(v.base64), p);
  };

  const forget = (rec: PendingRequest) => {
    if (!window.confirm("Forget this request? Only do this after checking on Solscan that the request account is closed. If it is still open, a new deposit is a second, separate deposit.")) return;
    ctrl.current?.abort();
    clearPending(rec.position);
    setPhase({ k: "edit" });
  };

  // Bring the result into view when the simulation finishes (the sheet is taller than a phone screen).
  const reviewRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (phase.k === "ready" || phase.k === "error") reviewRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [phase.k]);

  const title = `${position.market} ${position.side === "long" ? "Long" : "Short"}`;
  const stale = phase.k === "ready" && now - phase.p.preparedAt > MAX_AGE_MS;
  const unresolved = phase.k === "tracking" && (phase.st === null || !isTerminal(phase.st));
  const busy = phase.k === "preparing" || phase.k === "signing" || unresolved;
  const simFailed = phase.k === "ready" && !phase.p.sim.ok;
  // Stepper: 1 amount -> 2 simulate -> 3 review -> 4 sign.
  const step = phase.k === "edit" || phase.k === "error" ? 1 : phase.k === "preparing" ? 2 : phase.k === "ready" ? 3 : 4;
  const done = phase.k === "tracking" && phase.st?.k === "filled";
  const distNow = preview?.distBefore ?? (mark > 0 ? (position.side === "long" ? (mark - position.liquidationPrice) / mark : (position.liquidationPrice - mark) / mark) : null);

  return (
    <div className="fade-in fixed inset-0 z-40 flex items-end justify-center bg-black/60 backdrop-blur-sm sm:items-center sm:p-4" onClick={(e) => e.target === e.currentTarget && phase.k !== "signing" && onClose()}>
      <div role="dialog" aria-modal="true" aria-labelledby="ac-title" className="card sheet-in flex max-h-[94dvh] w-full max-w-xl flex-col overflow-hidden rounded-b-none sm:max-h-[90vh] sm:rounded-b-[var(--radius)]">
        <div className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-line-strong sm:hidden" aria-hidden />
        <div className="flex items-start justify-between gap-3 px-4 pt-3 sm:px-5 sm:pt-5">
          <div className="min-w-0">
            <p className="eyebrow">Jupiter Perps · the only transaction this app can build</p>
            <h2 id="ac-title" className="mt-1 flex flex-wrap items-center gap-2 text-lg font-semibold tracking-tight">
              Add collateral · Jupiter {title}
              <SidePill side={position.side} />
            </h2>
          </div>
          <button className="btn btn-ghost btn-icon shrink-0" onClick={onClose} aria-label="Close" disabled={phase.k === "signing"}>
            <Close size={18} />
          </button>
        </div>

        <ol className="mt-3 grid grid-cols-4 gap-1 px-4 sm:px-5" aria-label="Steps">
          {(["Amount", "Simulate", "Review", "Sign"] as const).map((name, i) => {
            const n = i + 1;
            const failed = n === 2 && simFailed;
            const complete = !failed && (n < step || (n === 4 && done));
            const current = n === step && !complete;
            return (
              <li key={name} aria-current={current ? "step" : undefined} className="flex flex-col gap-1.5">
                <span className={`h-1 rounded-full transition-colors ${failed ? "bg-danger" : complete ? "bg-safe" : current ? "bg-accent" : "bg-surface-2"}`} />
                <span className={`flex items-center gap-1.5 text-[11px] font-medium ${failed ? "text-danger" : current ? "text-ink" : complete ? "text-muted" : "text-faint"}`}>
                  <span className={`num grid h-4 w-4 place-items-center rounded-full text-[10px] ${failed ? "bg-danger text-bg" : complete ? "bg-safe text-bg" : current ? "bg-accent text-accent-ink" : "bg-surface-2"}`}>
                    {failed ? "!" : complete ? <Check size={10} strokeWidth={3} /> : n}
                  </span>
                  {name}
                  {current && n === 2 && <Spinner size={11} />}
                </span>
              </li>
            );
          })}
        </ol>

        <div className="flex-1 overflow-y-auto px-4 pb-4 pt-4 sm:px-5 sm:pb-5">
          <p className="text-[13px] leading-relaxed text-muted">
            Deposits {col?.symbol ?? "?"} into this existing position (size unchanged). One Jupiter Perps instruction; Jupiter&apos;s keeper executes it
            seconds later.
          </p>
          <p className="mt-2 flex items-start gap-2 rounded-lg bg-surface-2 p-2.5 text-xs leading-relaxed text-muted">
            <Alert size={14} className="mt-0.5 shrink-0 text-watch" />
            <span>
              <b className="text-ink">Not yet proven on mainnet by our build</b>: the code matches real mainnet transactions byte for byte and passes
              simulation, but no transaction from this app has landed yet.
            </span>
          </p>

          {!col && (
            <p className="mt-3 flex items-center gap-2 text-sm text-danger">
              <XOctagon size={15} /> This position&apos;s collateral token is not supported (SOL, USDC, USDT only).
            </p>
          )}
          {!position.core && phase.k !== "tracking" && (
            <p className="mt-3 flex items-center gap-2 text-sm text-danger">
              <XOctagon size={15} /> Exact on-chain data unavailable (API fallback): cannot build safely.
            </p>
          )}

          {col && position.core && (
            <>
              <div className="mt-4 flex flex-col gap-1.5">
                <label htmlFor="ac-amount" className="text-sm font-medium">
                  Amount ({col.symbol})
                </label>
                <div className="flex gap-2">
                  <div className="relative min-w-0 flex-1">
                    <input
                      id="ac-amount"
                      ref={input}
                      inputMode="decimal"
                      autoComplete="off"
                      className="field num pr-24 text-lg"
                      placeholder={col.symbol === "SOL" ? "0.1" : "10"}
                      value={text}
                      onChange={(e) => {
                        setText(e.target.value);
                        if (phase.k === "ready" || phase.k === "error" || (phase.k === "tracking" && !unresolved)) setPhase({ k: "edit" });
                      }}
                      aria-invalid={text !== "" && amount === null}
                      disabled={busy}
                    />
                    <span className="num pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted">
                      {preview ? `≈ ${fmtUsd(preview.addedUsd)}` : col.symbol}
                    </span>
                  </div>
                  <button className="btn btn-primary btn-lg shrink-0" onClick={prepare} disabled={!amount || amount <= 0n || busy}>
                    {phase.k === "preparing" ? (
                      <>
                        <Spinner size={15} /> Checking…
                      </>
                    ) : (
                      "Check & simulate"
                    )}
                  </button>
                </div>
                {text !== "" && amount === null && <p className="text-xs text-danger">Enter a number with at most {col.decimals} decimals.</p>}
              </div>

              <section aria-label="Preview" className="tile mt-4 p-3.5">
                <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3">
                  <Side title="Now" liq={position.liquidationPrice} dist={distNow} />
                  <ArrowRight size={18} className={preview ? "text-accent" : "text-faint"} />
                  <Side title="After (≈)" liq={preview?.liqAfter ?? null} dist={preview?.distAfter ?? null} strong />
                </div>
                <dl className="num mt-3 grid grid-cols-[1fr_auto_auto] gap-x-4 gap-y-1 border-t border-line pt-3 text-[13px]">
                  <dt className="font-sans text-muted">Liquidation price</dt>
                  <dd className="text-right text-muted">{fmtPrice(position.liquidationPrice)}</dd>
                  <dd className="text-right font-semibold">{preview ? fmtPrice(preview.liqAfter) : "—"}</dd>
                  <dt className="font-sans text-muted">Distance</dt>
                  <dd className="text-right text-muted">{preview ? fmtPct(preview.distBefore) : fmtPct(distNow)}</dd>
                  <dd className="text-right font-semibold">{preview ? fmtPct(preview.distAfter) : "—"}</dd>
                  <dt className="font-sans text-muted">Collateral</dt>
                  <dd className="text-right text-muted">{fmtUsd(position.collateralUsd)}</dd>
                  <dd className="text-right">{preview ? fmtUsd(preview.collateralAfterUsd) : "—"}</dd>
                  <dt className="font-sans text-muted">Leverage</dt>
                  <dd className="text-right text-muted">{(position.sizeUsd / position.collateralUsd).toFixed(2)}×</dd>
                  <dd className="text-right">{preview ? `${preview.leverageAfter.toFixed(2)}×` : "—"}</dd>
                </dl>
                <p className="mt-2 text-[11px] leading-relaxed text-faint">
                  ≈: the keeper credits {col.symbol} at the oracle price when it executes{col.symbol === "SOL" ? ` (preview uses ${fmtPrice(collateralPrice)})` : " (≈ $1)"}.
                </p>
              </section>
            </>
          )}

          {phase.k === "preparing" && (
            <ul className="mt-4 flex flex-col gap-1.5 text-[13px] text-muted" role="status">
              {["Reading the position fresh from chain", "Building the transaction", "Checking every instruction and account (guard)", "Simulating on mainnet"].map((t) => (
                <li key={t} className="flex items-center gap-2">
                  <Spinner size={13} /> {t}
                </li>
              ))}
            </ul>
          )}

          <div ref={reviewRef} className="scroll-mt-2" />
          {phase.k === "error" && (
            <p role="alert" className="mt-4 flex items-start gap-2 rounded-lg border border-danger/50 bg-danger/10 p-3 text-sm text-danger">
              <Alert size={16} className="mt-0.5 shrink-0" />
              <span>{phase.msg}</span>
            </p>
          )}

          {(phase.k === "ready" || phase.k === "signing" || (phase.k === "tracking" && phase.p)) && col && (
            <Review p={phase.p!} position={position} symbol={col.symbol} decimals={col.decimals} title={title} liqAfter={phase.p!.liqAfter} />
          )}
          {phase.k === "tracking" && <Status rec={phase.rec} st={phase.st} onForget={() => forget(phase.rec)} />}
        </div>

        {(phase.k === "ready" || phase.k === "signing") && (
          <div className="shrink-0 border-t border-line bg-surface px-4 py-3 sm:px-5">
            {phase.k === "signing" ? (
              <p className="flex items-center gap-2 text-sm">
                <Spinner size={15} /> Waiting for your wallet to sign… check the wallet window. Nothing is sent until the signed bytes are checked.
              </p>
            ) : !phase.p.sim.ok ? (
              <p className="flex items-start gap-2 text-sm text-danger">
                <XOctagon size={16} className="mt-0.5 shrink-0" />
                <span>Simulation failed, so signing is not offered: {phase.p.sim.error}</span>
              </p>
            ) : stale ? (
              <button className="btn btn-lg w-full" onClick={prepare}>
                Prepared {Math.round((now - phase.p.preparedAt) / 1000)} s ago: re-check
              </button>
            ) : isOwner ? (
              <div className="flex flex-col gap-2">
                {waitedForSwitch && ownerTag && <SwitchPrompt wallet={ownerTag} state="switched" />}
                <button className="btn btn-primary btn-lg w-full" onClick={() => sign(phase.p)}>
                  <Lock size={16} /> Sign in wallet
                </button>
              </div>
            ) : mustSwitch && ownerTag ? (
              <div className="flex flex-col gap-2">
                <SwitchPrompt wallet={ownerTag} state={connected ? "wrong-account" : "waiting"} currentAddress={publicKey?.toBase58()} />
                {onSwitchWallet ? (
                  <button className="btn self-start" onClick={onSwitchWallet}>
                    Open {ownerTag.via ?? "that wallet"}
                  </button>
                ) : (
                  !connected && <ConnectButton navigate={false} variant="default" label={`Connect ${ownerTag.via ?? "your wallet"}`} shortLabel="Connect" />
                )}
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
                <span className="flex items-center gap-2 text-muted">
                  <Eye size={15} className="shrink-0" />
                  {connected ? "The connected wallet does not own this position." : "Preview only. Connect the owner wallet to sign:"}
                </span>
                {!connected && <ConnectButton navigate={false} label="Connect this wallet to act" shortLabel="Connect to act" />}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** One side of the before/after picture: liquidation price + the distance gauge. */
function Side({ title, liq, dist, strong = false }: { title: string; liq: number | null; dist: number | null; strong?: boolean }) {
  const d = useTween(dist);
  const level = dist === null ? "unknown" : riskLevel(riskState(dist), dist);
  return (
    <div className="min-w-0" data-level={level}>
      <div className="text-[11px] uppercase tracking-wider text-faint">{title}</div>
      <div className={`num truncate text-xl tracking-tight ${strong ? "font-semibold" : "text-muted"}`}>{liq === null ? "—" : fmtPrice(liq)}</div>
      <div className="mt-1.5 flex items-center gap-2">
        <DistanceBar distance={d} level={level} className="flex-1" />
        <span className={`num w-12 text-right text-xs ${strong ? "lvl-text font-semibold" : "text-muted"}`}>{fmtPct(d)}</span>
      </div>
    </div>
  );
}

function Review({ p, position, symbol, decimals, title, liqAfter }: { p: Prepared; position: JupiterPosition; symbol: string; decimals: number; title: string; liqAfter: number | null }) {
  const g = p.guard;
  const lamports = (v: bigint) => `${formatUnits(v, 9)} SOL`;
  const amount = `${formatUnits(g.params.collateralTokenDelta, decimals)} ${symbol}`;
  return (
    <section aria-label="What you sign" className="mt-4 overflow-hidden rounded-xl border border-line">
      <div data-level={p.sim.ok ? "safe" : "danger"} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-3"
        style={{ background: "color-mix(in srgb, var(--lvl) 10%, transparent)" }}>
        <span className="lvl-text flex items-center gap-2 text-[15px] font-semibold">
          {p.sim.ok ? <CheckCircle size={18} /> : <XOctagon size={18} />}
          {p.sim.ok ? "Simulation succeeded" : "Simulation failed"}
        </span>
        <span className="num text-xs text-muted">
          {p.sim.unitsConsumed?.toLocaleString() ?? "?"} CU · fee ≤ {lamports(p.sim.feeLamports)}
        </span>
      </div>
      <div className="p-3.5 text-sm">
        <h3 className="flex items-center gap-2 font-semibold">
          <Shield size={15} className="text-accent" /> What you sign
        </h3>
        <p className="mt-1.5 leading-relaxed">
          You deposit <b className="num">{amount}</b> into your <b>{title}</b> on Jupiter Perps. The position size does not change
          {liqAfter !== null && (
            <>
              ; the liquidation price moves to about <b className="num">{fmtPrice(liqAfter)}</b>
            </>
          )}
          . This transaction cannot do anything else. Your wallet is asked only to sign; the app then checks that the signed
          bytes are exactly these (same instructions, accounts and blockhash) and broadcasts them itself. If the wallet changed
          anything, nothing is sent.
        </p>
        <ul className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
          <li className="flex items-center gap-1.5">
            <Check size={13} className="text-safe" strokeWidth={2.5} /> Fresh position read
          </li>
          <li className="flex items-center gap-1.5">
            <Check size={13} className="text-safe" strokeWidth={2.5} /> Instruction allow-list (guard) passed
          </li>
          <li className="flex items-center gap-1.5">
            {p.sim.ok ? <Check size={13} className="text-safe" strokeWidth={2.5} /> : <XOctagon size={13} className="text-danger" />}
            {p.sim.ok ? "Simulation succeeded" : "Simulation failed"}
          </li>
        </ul>
        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 border-t border-line pt-3 text-[13px]">
          <dt className="text-muted">Program</dt>
          <dd className="min-w-0">
            Jupiter Perps <span className="num block break-all text-[11px] text-faint">{PERPS_PROGRAM_ID}</span>
          </dd>
          <dt className="text-muted">Instruction</dt>
          <dd className="min-w-0 break-words">createIncreasePositionMarketRequest · size change 0 (collateral only) · no swap</dd>
          <dt className="text-muted">Position</dt>
          <dd>
            <a className="num inline-flex items-center gap-1 underline decoration-[var(--border-strong)] underline-offset-2" href={explorer("account", position.pubkey)} target="_blank" rel="noreferrer">
              {shortAddr(position.pubkey)} <External size={11} />
            </a>{" "}
            ({position.market} {position.side})
          </dd>
          <dt className="text-muted">Amount</dt>
          <dd className="num font-semibold">{amount}</dd>
          <dt className="text-muted">Funds go to</dt>
          <dd>
            the request escrow{" "}
            <a className="num underline decoration-[var(--border-strong)] underline-offset-2" href={explorer("account", g.positionRequestAta)} target="_blank" rel="noreferrer">
              {shortAddr(g.positionRequestAta)}
            </a>{" "}
            (owned by request <span className="num">{shortAddr(g.positionRequest)}</span>) until Jupiter&apos;s keeper executes; if it rejects, the keeper returns them.
          </dd>
          <dt className="text-muted">Price bound</dt>
          <dd className="num">
            {position.side === "long" ? "max" : "min"} {fmtPrice(Number(g.params.priceSlippage) / 1e6)}
          </dd>
          <dt className="text-muted">Network fee</dt>
          <dd className="num">
            ≤ {lamports(p.sim.feeLamports)} · {p.sim.unitsConsumed?.toLocaleString() ?? "?"} CU used (limit {g.cuLimit.toLocaleString()})
          </dd>
          <dt className="text-muted">Rent</dt>
          <dd>≈ 0.0037 SOL for the request accounts, refunded to you when the keeper closes the request</dd>
          {g.path === "sol" && (
            <>
              <dt className="text-muted">wSOL</dt>
              <dd>SOL is wrapped in your own wSOL account and that account is closed afterwards (any wSOL you held there comes back as SOL).</dd>
            </>
          )}
        </dl>
        <details className="mt-3 rounded-lg bg-surface-2 px-3 py-2">
          <summary className="cursor-pointer text-xs font-medium text-muted">Raw transaction</summary>
          <ol className="num mt-2 list-decimal pl-5 text-[11px]">
            {g.message.instructions.map((ix, i) => (
              <li key={i} className="break-all">
                {g.kinds[i].kind} · {ix.programId}
                <ul className="pl-3 text-faint">
                  {ix.accounts.map((a, j) => (
                    <li key={j}>
                      {a.pubkey}
                      {a.isSigner ? " (signer)" : ""}
                      {a.isWritable ? " (writable)" : ""}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>
          <p className="num mt-2 break-all text-[11px] text-faint">base64: {p.base64}</p>
          {!p.sim.ok && <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap text-[11px]">{p.sim.logs.slice(-12).join("\n")}</pre>}
        </details>
      </div>
    </section>
  );
}

function Status({ rec, st, onForget }: { rec: PendingRequest; st: PostSignState | null; onForget: () => void }) {
  const link = (kind: "tx" | "account", v: string) => (
    <a className="num inline-flex items-center gap-1 underline decoration-[var(--border-strong)] underline-offset-2" href={explorer(kind, v)} target="_blank" rel="noreferrer">
      {shortAddr(v)} <External size={11} />
    </a>
  );
  const tx = link("tx", rec.signature);
  const k = st?.k ?? "checking";
  const level = k === "filled" ? "safe" : k === "failed" ? "danger" : k === "expired" || k === "closed-unfilled" ? "watch" : "unknown";
  const working = !st || !isTerminal(st);
  const age = Date.now() - rec.createdAt;
  const slow = age > 120_000;
  return (
    <div role="status" aria-live="polite" data-level={level} data-post-sign={k} className="mt-4 flex items-start gap-2.5 rounded-xl border p-3.5 text-sm"
      style={{ borderColor: "color-mix(in srgb, var(--lvl) 40%, transparent)", background: "color-mix(in srgb, var(--lvl) 8%, transparent)" }}>
      <span className="lvl-text mt-0.5 shrink-0">
        {working ? <Spinner size={16} /> : k === "filled" ? <CheckCircle size={16} /> : k === "failed" ? <XOctagon size={16} /> : <Alert size={16} />}
      </span>
      <div className="flex min-w-0 flex-col gap-1.5">
        {k === "checking" && <p>Checking the chain for your earlier request {tx} ({rec.amount})… A new deposit is blocked until its outcome is known.</p>}
        {k === "sending" && <p>Signed bytes verified. Broadcasting {tx}… Do not sign again.</p>}
        {k === "submitted" && <p>Sent {tx}. Not yet confirmed on chain; checking. Do not sign again.</p>}
        {st?.k === "refused-checking" && (
          <p>The RPC node refused the transaction ({st.error}), so it was most likely not broadcast. Checking until its blockhash expires (about a minute) to confirm nothing moved. Do not sign again yet.</p>
        )}
        {st?.k === "unknown" && <p>Status unknown: {st.reason}. Still checking; do not sign again. You can look the transaction up yourself: {tx}.</p>}
        {st?.k === "expired" && (
          <p>
            Not landed: the transaction&apos;s blockhash expired (finalized block height passed its limit) and the network never recorded it{st.refused ? ` (refused: ${st.refused})` : ""}.
            Nothing moved. You can prepare a new deposit.
          </p>
        )}
        {st?.k === "failed" && (
          <p className="text-danger">Landed with an error ({st.error}): the program rejected it, so no collateral moved; only the network fee was charged. Tx {tx}.</p>
        )}
        {k === "pending-keeper" && (
          <p>
            Confirmed on chain ({tx}). Your {rec.amount} sits in the request escrow {link("account", rec.positionRequestAta)} until Jupiter&apos;s keeper executes the
            request (usually seconds).{slow ? " This is taking longer than usual." : ""}
          </p>
        )}
        {st?.k === "filled" && (
          <p data-state="safe">
            <span className="state-text font-semibold">Done, confirmed on chain.</span> Collateral <span className="num">{fmtUsd(st.before)} → {fmtUsd(st.after)}</span>. Tx {tx}.
          </p>
        )}
        {k === "closed-unfilled" && (
          <p>
            Jupiter&apos;s keeper closed the request without executing it; the position&apos;s collateral did not change. The program&apos;s close instruction sends the escrowed
            tokens and rent back to your wallet: check the request {link("account", rec.positionRequest)} on Solscan. Tx {tx}.
          </p>
        )}
        {working && (k === "pending-keeper" || k === "unknown" || slow) && (
          <p className="text-xs text-muted">
            Only Jupiter&apos;s keeper can execute or close a request (the program&apos;s <code>closePositionRequest</code> requires the keeper&apos;s signature), so this app has no
            cancel button. Request account: {link("account", rec.positionRequest)}. You can also check the position on{" "}
            <a className="underline" href={JUP_PERPS_UI} target="_blank" rel="noreferrer">jup.ag/perps</a>. You can close this window: the request is remembered in this
            browser and a new deposit for this position stays blocked until its outcome is known.
          </p>
        )}
        {working && age > FORGET_AFTER_MS && (
          <button className="btn btn-ghost self-start text-xs" onClick={onForget}>
            I checked on Solscan: forget this request
          </button>
        )}
      </div>
    </div>
  );
}

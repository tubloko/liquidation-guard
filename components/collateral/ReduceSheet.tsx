"use client";
// Reduce a Jupiter Perps position: close part of its size so the liquidation price moves away, or close all of it
// (docs/jupiter-partial-close.md). Longs choose the payout token: their collateral token or USDC (Jupiter's pool swap).
// share or target distance -> live preview -> fresh read + build + guard + simulate -> review ("what you sign") -> sign in
// the connected wallet (signTransaction only) -> signed-bytes check -> broadcast -> track the keeper's execution.
// The same trust model as AddCollateralSheet: the sign button exists only for the owner, after the guard and the
// simulation passed. A pasted (not connected) wallet gets the preview and the simulation, never the sign button.
// Loaded only when opened (next/dynamic in the cockpit).
import { useEffect, useMemo, useRef, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { trackAction } from "@/lib/metrics/client";
import type { JupiterPosition } from "@kroklabs/core/jupiter/positions";
import type { Custody } from "@kroklabs/core/jupiter/layout";
import { CUSTODIES } from "@kroklabs/core/jupiter/constants";
import { PERPS_PROGRAM_ID, REDUCE_MAX_FRACTION, REDUCE_SLIPPAGE_DEFAULT, REDUCE_SLIPPAGE_OPTIONS, WSOL_MINT } from "@kroklabs/core/tx/constants";
import { SUPPORTED_COLLATERAL, formatUnits, sendSigned, watchRequest } from "@/lib/tx/flow";
import { MIN_REDUCE_USD, prepareReduce, sizeForFraction, verifySignedReduce, type ReducePrepared } from "@/lib/tx/reduceFlow";
import { SWAP_FEE_BPS_ESTIMATE, fractionForDistance, previewCloseAll, previewReduce, type ClosePreview, type ReducePreview } from "@kroklabs/core/risk-core/jupiterMath";
import { isTerminal, type PostSignState } from "@/lib/tx/status";
import { clearPending, FORGET_AFTER_MS, loadPending, savePending, type PendingRequest } from "@/lib/tx/pending";
import { fmtPct, fmtPrice, fmtUsd, shortAddr } from "@/lib/format";
import ConnectButton from "../wallet/ConnectButton";
import type { WalletTag } from "@/lib/watchlist/types";
import { Alert, ArrowRight, Check, CheckCircle, External, Eye, Lock, Shield, Spinner, XOctagon } from "@/components/ui/icons";
import { SwitchPrompt } from "../wallet/WalletPrompts";
import { Button } from "@/components/ui/Button";
import { Sheet } from "@/components/ui/Sheet";
import { Field, LevelBox, Segmented, Tile } from "@/components/ui/primitives";
import LiqSide from "./LiqSide";
import JupiterActionTabs, { type JupiterAction } from "./JupiterActionTabs";

const MAX_AGE_MS = 45_000;
const explorer = (kind: "tx" | "account", v: string) => `https://solscan.io/${kind}/${v}`;
const linkClass = "num inline-flex items-center gap-1 underline decoration-[var(--border-strong)] underline-offset-2";

type Choice = "25" | "50" | "75" | "100" | "custom" | "dist";

interface Props {
  owner: string;
  position: JupiterPosition;
  custody: Custody;
  collateralCustody: Custody;
  mark: number;
  /** USD price of the collateral token (SOL mark, or 1 for stables): converts the payout to tokens. */
  collateralPrice: number;
  onClose: () => void;
  onDone: () => void;
  ownerTag?: WalletTag;
  onSwitchWallet?: () => void;
  /** Offers the other Jupiter action (Add collateral) in a tab row under the title. */
  onAction?: (a: JupiterAction) => void;
}

type Phase =
  | { k: "edit" }
  | { k: "preparing" }
  | { k: "ready"; p: ReducePrepared }
  | { k: "error"; msg: string }
  | { k: "signing"; p: ReducePrepared }
  | { k: "tracking"; rec: PendingRequest; st: PostSignState | null; p?: ReducePrepared };

/** "12.5" -> 0.125 for a share in percent, null when not a number in (0, max]. */
export function parsePct(s: string, max = 100): number | null {
  const t = s.trim().replace(/%$/, "").trim();
  if (!/^\d+(\.\d+)?$|^\.\d+$/.test(t)) return null;
  const v = Number(t);
  return v > 0 && v <= max ? v / 100 : null;
}

export default function ReduceSheet({ owner, position, custody, collateralCustody, mark, collateralPrice, onClose, onDone, ownerTag, onSwitchWallet, onAction }: Props) {
  const { publicKey, connected, signTransaction, wallet } = useWallet();
  const col = SUPPORTED_COLLATERAL[collateralCustody.mint];
  const [choice, setChoice] = useState<Choice>("25");
  const [custom, setCustom] = useState("");
  const [target, setTarget] = useState("");
  const [slippage, setSlippage] = useState<number>(REDUCE_SLIPPAGE_DEFAULT);
  // Payout token of a long: its own collateral token (SOL / ETH / BTC) or USDC through Jupiter's pool swap.
  const [usdc, setUsdc] = useState(false);
  const canUsdc = position.side === "long";
  const [phase, setPhase] = useState<Phase>({ k: "edit" });
  const [now, setNow] = useState(Date.now());
  const ctrl = useRef<AbortController | null>(null);
  const isOwner = connected && publicKey?.toBase58() === owner;
  const [waitedForSwitch, setWaitedForSwitch] = useState(false);
  const mustSwitch = !isOwner && ownerTag?.access === "mine";
  useEffect(() => {
    if (mustSwitch) setWaitedForSwitch(true);
  }, [mustSwitch]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && phase.k !== "signing" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, phase.k]);
  useEffect(() => () => ctrl.current?.abort(), []);
  // Usage counts (lib/metrics): the same three Jupiter steps as add collateral. Counts only.
  useEffect(() => trackAction("jupiter.preview"), []);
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

  const watch = (rec: PendingRequest, send?: Promise<unknown>, p?: ReducePrepared) => {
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
  // Idempotency: an unresolved reduce for this position (from this or an earlier visit) blocks a new one.
  useEffect(() => {
    const rec = loadPending(position.pubkey, undefined, "reduce");
    if (rec) watch(rec);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [position.pubkey]);

  const nowSec = Math.floor(now / 1000);
  const state = position.core ? { core: position.core, custody, collateralCustody } : null;
  const distTarget = choice === "dist" ? parsePct(target, 99) : null;
  const fraction = useMemo((): number | null => {
    if (choice === "custom") return parsePct(custom, REDUCE_MAX_FRACTION * 100);
    if (choice === "dist") return state && distTarget !== null ? fractionForDistance(state, distTarget, mark, nowSec, REDUCE_MAX_FRACTION) : null;
    return Number(choice) / 100;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [choice, custom, distTarget, state?.core, mark]);
  const entire = fraction === 1;
  const closeAll = useMemo((): ClosePreview | null => {
    if (!state || !entire) return null;
    try {
      return previewCloseAll(state, mark, nowSec);
    } catch {
      return null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state?.core, entire, mark]);
  const [preview, previewError] = useMemo((): [ReducePreview | null, string | null] => {
    if (!state || fraction === null || fraction === 1) return [null, null];
    try {
      const delta = sizeForFraction(state.core.sizeUsd, fraction);
      return delta >= MIN_REDUCE_USD ? [previewReduce(state, delta, mark, nowSec), null] : [null, "The part to close is below $1 of size."];
    } catch (e) {
      return [null, `Cannot close this part: ${e instanceof Error ? e.message : String(e)}.`];
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state?.core, fraction, mark]);

  const prepare = async () => {
    if (fraction === null) return;
    const pending = loadPending(position.pubkey, undefined, "reduce");
    if (pending) return watch(pending);
    if (loadPending(position.pubkey)) {
      setPhase({ k: "error", msg: "An add-collateral request for this position is still open. Wait for it to finish, then try again." });
      return;
    }
    ctrl.current?.abort();
    ctrl.current = new AbortController();
    setPhase({ k: "preparing" });
    try {
      const { prepared } = await prepareReduce({
        position: position.pubkey, custody: CUSTODIES[position.market], collateralCustody: CUSTODIES[position.collateral],
        wallet: owner, fraction, mark, slippage, usdc: canUsdc && usdc, signal: ctrl.current.signal,
      });
      setNow(Date.now());
      setPhase({ k: "ready", p: prepared });
      trackAction("jupiter.simulate");
    } catch (e) {
      if (!ctrl.current.signal.aborted) setPhase({ k: "error", msg: e instanceof Error ? e.message : String(e) });
    }
  };

  const sign = async (p: ReducePrepared) => {
    if (!isOwner || !p.sim.ok || Date.now() - p.preparedAt > MAX_AGE_MS) return;
    const pending = loadPending(position.pubkey, undefined, "reduce");
    if (pending) return watch(pending);
    if (!signTransaction) {
      setPhase({ k: "error", msg: `${wallet?.adapter.name ?? "This wallet"} only offers sign-and-send, which lets it change the transaction. This app does not sign that way. Nothing was sent.` });
      return;
    }
    setPhase({ k: "signing", p });
    let signed: Uint8Array;
    try {
      signed = (await signTransaction(p.tx)).serialize();
    } catch (e) {
      setPhase({ k: "error", msg: `Wallet: ${e instanceof Error ? e.message : String(e)}. Nothing was sent by this app.` });
      return;
    }
    let v;
    try {
      v = verifySignedReduce(signed, p.guard.message.bytes, p.intent);
    } catch (e) {
      setPhase({ k: "error", msg: e instanceof Error ? e.message : String(e) });
      return;
    }
    const rec: PendingRequest = {
      v: 1, kind: "reduce", ...(p.intent.entire ? { entire: true as const } : {}), position: position.pubkey, owner, signature: v.signature, positionRequest: p.guard.positionRequest, positionRequestAta: p.guard.positionRequestAta,
      lastValidBlockHeight: p.lastValidBlockHeight, collateralBefore: p.sizeUsdBefore.toString(),
      amount: p.intent.entire ? "the whole position" : `${fmtUsd(Number(p.guard.params.sizeUsdDelta) / 1e6)} of size`, createdAt: Date.now(),
    };
    // Stored before broadcasting: without it a reload could not stop a second request while this one may land.
    if (!savePending(rec)) {
      setPhase({ k: "error", msg: "This browser blocks local storage, so the app cannot remember the request across a reload and cannot guarantee it will not send a second one. Nothing was sent." });
      return;
    }
    trackAction("jupiter.sign");
    watch(rec, sendSigned(v.base64), p);
  };

  const forget = (rec: PendingRequest) => {
    if (!window.confirm("Forget this request? Only do this after checking on Solscan that the request account is closed.")) return;
    ctrl.current?.abort();
    clearPending(rec.position, undefined, "reduce");
    setPhase({ k: "edit" });
  };

  const reviewRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (phase.k === "ready" || phase.k === "error") reviewRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [phase.k]);

  const stale = phase.k === "ready" && now - phase.p.preparedAt > MAX_AGE_MS;
  const unresolved = phase.k === "tracking" && (phase.st === null || !isTerminal(phase.st));
  const busy = phase.k === "preparing" || phase.k === "signing" || unresolved;
  const simFailed = phase.k === "ready" && !phase.p.sim.ok;
  const step = phase.k === "edit" || phase.k === "error" ? 1 : phase.k === "preparing" ? 2 : phase.k === "ready" ? 3 : 4;
  const done = phase.k === "tracking" && phase.st?.k === "filled";
  const distNow = mark > 0 ? (position.side === "long" ? (mark - position.liquidationPrice) / mark : (position.liquidationPrice - mark) / mark) : null;
  const edit = (f: () => void) => {
    f();
    if (phase.k === "ready" || phase.k === "error" || (phase.k === "tracking" && !unresolved)) setPhase({ k: "edit" });
  };
  const symbol = col?.symbol ?? "?";
  const payUsdc = canUsdc && usdc;
  const receiveUsd = entire ? closeAll?.receiveUsd ?? null : preview?.receiveUsd ?? null;
  // Tokens paid out: the collateral token at the mark, or USDC after the pool's swap fee (estimate).
  const receiveText =
    receiveUsd === null || receiveUsd <= 0
      ? "nothing"
      : payUsdc
        ? `≈ ${(receiveUsd * (1 - Number(SWAP_FEE_BPS_ESTIMATE) / 1e4)).toFixed(2)} USDC`
        : collateralPrice > 0
          ? `≈ ${(receiveUsd / collateralPrice).toFixed(col && col.decimals > 6 ? 4 : 2)} ${symbol} (${fmtUsd(receiveUsd)})`
          : fmtUsd(receiveUsd);

  return (
    <Sheet
      labelledBy="rd-title"
      onClose={onClose}
      locked={phase.k === "signing"}
      data-testid="reduce-sheet"
      heading={
        <h2 id="rd-title" className="text-[20px] font-semibold tracking-tight">
          Reduce · {position.market} {position.side}
        </h2>
      }
    >
      {onAction && <JupiterActionTabs value="reduce" onChange={onAction} disabled={busy} />}
      <ol className="mt-3 grid grid-cols-4 gap-1 px-4 sm:px-5" aria-label="Steps">
        {(["Size", "Simulate", "Review", "Sign"] as const).map((name, i) => {
          const n = i + 1;
          const failed = n === 2 && simFailed;
          const complete = !failed && (n < step || (n === 4 && done));
          const current = n === step && !complete;
          return (
            <li key={name} aria-current={current ? "step" : undefined} className="flex flex-col gap-1.5">
              <span className={`h-1 rounded-full transition-colors ${failed ? "bg-danger" : complete ? "bg-safe" : current ? "bg-accent" : "bg-surface-2"}`} />
              <span className={`flex items-center gap-1.5 text-[11px] font-medium ${failed ? "text-danger" : current ? "text-ink" : complete ? "text-muted" : "text-faint"}`}>
                <span className={`num grid h-4 w-4 place-items-center rounded-full text-[11px] ${failed ? "bg-danger text-bg" : complete ? "bg-safe text-bg" : current ? "bg-accent text-accent-ink" : "bg-surface-2"}`}>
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
          {entire ? "Closes the whole position." : "Closes part of the size. The collateral stays, so the liquidation price moves away."}
        </p>
        <p className="mt-2 flex items-start gap-2 rounded-lg bg-surface-2 p-2.5 text-[13px] leading-relaxed text-ink">
          <Alert size={14} className="mt-0.5 shrink-0 text-watch" />
          <span>
            <b>Not yet proven on mainnet</b>: it passes simulation, but no reduce from this app has landed yet.
          </span>
        </p>

        {!col && (
          <p className="mt-3 flex items-center gap-2 text-[13px] text-danger">
            <XOctagon size={15} /> This position&apos;s collateral token is not supported (SOL, USDC, USDT only).
          </p>
        )}
        {!position.core && phase.k !== "tracking" && (
          <p className="mt-3 flex items-center gap-2 text-[13px] text-danger">
            <XOctagon size={15} /> Exact on-chain data unavailable (API fallback): cannot build safely.
          </p>
        )}

        {col && position.core && (
          <>
            <div className="mt-4 flex flex-col gap-2">
              <span className="text-[13px] font-medium" id="rd-share">
                Close
              </span>
              <Segmented
                mode="pressed"
                label="Share of the size to close"
                value={choice}
                disabled={busy}
                itemClassName="num"
                onChange={(v) => edit(() => setChoice(v))}
                options={[
                  { value: "25", label: "25%" },
                  { value: "50", label: "50%" },
                  { value: "75", label: "75%" },
                  { value: "100", label: "All" },
                  { value: "custom", label: "Custom" },
                  { value: "dist", label: "To distance" },
                ]}
              />
              {choice === "custom" && (
                <div className="flex items-center gap-2">
                  <Field
                    aria-label="Share of the size, percent"
                    inputMode="decimal"
                    autoComplete="off"
                    className="num w-28"
                    placeholder="40"
                    value={custom}
                    disabled={busy}
                    invalid={custom !== "" && fraction === null}
                    onChange={(e) => edit(() => setCustom(e.target.value))}
                  />
                  <span className="text-[13px] text-muted">% of the size (up to {REDUCE_MAX_FRACTION * 100}%)</span>
                </div>
              )}
              {choice === "dist" && (
                <div className="flex flex-wrap items-center gap-2">
                  <Field
                    aria-label="Target distance, percent"
                    inputMode="decimal"
                    autoComplete="off"
                    className="num w-28"
                    placeholder="15"
                    value={target}
                    disabled={busy}
                    invalid={target !== "" && distTarget === null}
                    onChange={(e) => edit(() => setTarget(e.target.value))}
                  />
                  <span className="text-[13px] text-muted">
                    % distance{" "}
                    {distTarget !== null &&
                      (fraction === null ? (
                        <span className="text-danger">· not reachable by closing up to {REDUCE_MAX_FRACTION * 100}%</span>
                      ) : (
                        <span className="num text-ink">· closes {fmtPct(fraction, 0)}</span>
                      ))}
                  </span>
                </div>
              )}
            </div>

            {previewError && (
              <p className="mt-2 flex items-start gap-2 text-[13px] text-danger">
                <XOctagon size={15} className="mt-0.5 shrink-0" /> {previewError}
              </p>
            )}
            {entire ? (
              <Tile aria-label="Preview" as="section" className="mt-4 p-3.5">
                <p className="text-[15px]">
                  Closes the whole <span className="num">{fmtUsd(position.sizeUsd)}</span> position and returns what is left of its collateral.
                </p>
                {closeAll && (
                  <dl className="num mt-3 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-[13px]">
                    <dt className="font-sans text-muted">Collateral</dt>
                    <dd className="text-right">{fmtUsd(position.collateralUsd)}</dd>
                    <dt className="font-sans text-muted">Close fee</dt>
                    <dd className="text-right">{fmtUsd(closeAll.closeFeeUsd)}</dd>
                    <dt className="font-sans text-muted">Borrow fee due</dt>
                    <dd className="text-right">{fmtUsd(closeAll.borrowFeeUsd)}</dd>
                    <dt className="font-sans text-muted">PnL</dt>
                    <dd className="text-right">{fmtUsd(closeAll.pnlUsd, { sign: true })}</dd>
                    <dt className="font-sans text-muted">You receive</dt>
                    <dd className="text-right">{receiveText}</dd>
                  </dl>
                )}
              </Tile>
            ) : (
            <Tile aria-label="Preview" as="section" className="mt-4 p-3.5">
              <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3">
                <LiqSide title="Now" liq={position.liquidationPrice} dist={preview?.distBefore ?? distNow} />
                <ArrowRight size={18} className={preview ? "text-accent" : "text-faint"} />
                <LiqSide title="After (≈)" liq={preview?.liqAfter ?? null} dist={preview?.distAfter ?? null} strong />
              </div>
              <dl className="num mt-3 grid grid-cols-[1fr_auto_auto] gap-x-4 gap-y-1 pt-1 text-[13px]">
                <dt className="font-sans text-muted">Size</dt>
                <dd className="text-right text-muted">{fmtUsd(position.sizeUsd)}</dd>
                <dd className="text-right">{preview ? fmtUsd(preview.sizeAfterUsd) : "—"}</dd>
                <dt className="font-sans text-muted">Collateral</dt>
                <dd className="text-right text-muted">{fmtUsd(position.collateralUsd)}</dd>
                <dd className="text-right">{preview ? fmtUsd(preview.collateralAfterUsd) : "—"}</dd>
                <dt className="font-sans text-muted">Leverage</dt>
                <dd className="text-right text-muted">{(position.sizeUsd / position.collateralUsd).toFixed(2)}×</dd>
                <dd className="text-right">{preview ? `${preview.leverageAfter.toFixed(2)}×` : "—"}</dd>
              </dl>
              {preview && (
                <dl className="num mt-3 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-[13px]">
                  <dt className="font-sans text-muted">Close fee</dt>
                  <dd className="text-right">{fmtUsd(preview.closeFeeUsd)}</dd>
                  <dt className="font-sans text-muted">Borrow fee due</dt>
                  <dd className="text-right">{fmtUsd(preview.borrowFeeUsd)}</dd>
                  <dt className="font-sans text-muted">PnL on the closed part</dt>
                  <dd className="text-right">{fmtUsd(preview.pnlUsd, { sign: true })}</dd>
                  <dt className="font-sans text-muted">You receive</dt>
                  <dd className="text-right">
                    {receiveText}
                  </dd>
                </dl>
              )}
            </Tile>
            )}

            {canUsdc && (
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <span className="text-[13px] font-medium">Receive</span>
                <Segmented
                  mode="pressed"
                  label="Payout token"
                  value={usdc ? "usdc" : "own"}
                  disabled={busy}
                  onChange={(v) => edit(() => setUsdc(v === "usdc"))}
                  options={[
                    { value: "own", label: symbol },
                    { value: "usdc", label: "USDC" },
                  ]}
                />
                {usdc && <span className="text-[13px] text-muted">Jupiter&apos;s pool swaps it (fee about 0.1%).</span>}
              </div>
            )}

            <div className="mt-4 flex flex-wrap items-center gap-2">
              <span className="text-[13px] font-medium">Max price move</span>
              <Segmented
                mode="pressed"
                label="Max price move before execution"
                value={slippage}
                disabled={busy}
                itemClassName="num"
                onChange={(v) => edit(() => setSlippage(v))}
                options={REDUCE_SLIPPAGE_OPTIONS.map((s) => ({ value: s, label: fmtPct(s, s < 0.01 ? 1 : 0) }))}
              />
            </div>
            <p className="mt-2 text-[13px] leading-relaxed text-muted">
              Jupiter&apos;s keeper executes the request within seconds. If the price moves past your bound first, the keeper closes it and nothing changes.
            </p>

            <Button variant="primary" size="lg" className="mt-4 w-full" onClick={prepare} disabled={fraction === null || (entire ? !closeAll : !preview) || busy}>
              {phase.k === "preparing" ? (
                <>
                  <Spinner size={15} /> Checking…
                </>
              ) : (
                "Check & simulate"
              )}
            </Button>
          </>
        )}

        {phase.k === "preparing" && (
          <ul className="mt-4 flex flex-col gap-1.5 text-[13px] text-muted" role="status">
            {["Reading the position", "Building", "Checking every instruction", "Simulating on mainnet"].map((t) => (
              <li key={t} className="flex items-center gap-2">
                <Spinner size={13} /> {t}
              </li>
            ))}
          </ul>
        )}

        <div ref={reviewRef} className="scroll-mt-2" />
        {phase.k === "error" && (
          <p role="alert" className="mt-4 flex items-start gap-2 rounded-lg border border-danger/50 bg-danger/10 p-3 text-[13px] text-danger">
            <Alert size={16} className="mt-0.5 shrink-0" />
            <span>{phase.msg}</span>
          </p>
        )}

        {(phase.k === "ready" || phase.k === "signing" || (phase.k === "tracking" && phase.p)) && col && (
          <Review p={phase.p!} position={position} symbol={symbol} isSol={collateralCustody.mint === WSOL_MINT} />
        )}
        {phase.k === "tracking" && <Status rec={phase.rec} st={phase.st} onForget={() => forget(phase.rec)} />}
      </div>

      {(phase.k === "ready" || phase.k === "signing") && (
        <div className="shrink-0 bg-surface px-4 py-3 sm:px-5">
          {phase.k === "signing" ? (
            <p className="flex items-center gap-2 text-[13px]">
              <Spinner size={15} /> Waiting for your wallet… Nothing is sent until the signed bytes are checked.
            </p>
          ) : !phase.p.sim.ok ? (
            <p className="flex items-start gap-2 text-[13px] text-danger">
              <XOctagon size={16} className="mt-0.5 shrink-0" />
              <span>Simulation failed, so signing is not offered: {phase.p.sim.error}</span>
            </p>
          ) : stale ? (
            <Button size="lg" className="w-full" onClick={prepare}>
              Prepared {Math.round((now - phase.p.preparedAt) / 1000)} s ago: re-check
            </Button>
          ) : isOwner ? (
            <div className="flex flex-col gap-2">
              {waitedForSwitch && ownerTag && <SwitchPrompt wallet={ownerTag} state="switched" />}
              <Button variant="primary" size="lg" className="w-full" onClick={() => sign(phase.p)}>
                <Lock size={16} /> Sign in wallet
              </Button>
            </div>
          ) : mustSwitch && ownerTag ? (
            <div className="flex flex-col gap-2">
              <SwitchPrompt wallet={ownerTag} state={connected ? "wrong-account" : "waiting"} currentAddress={publicKey?.toBase58()} />
              {onSwitchWallet ? (
                <Button className="self-start" onClick={onSwitchWallet}>
                  Open {ownerTag.via ?? "that wallet"}
                </Button>
              ) : (
                !connected && <ConnectButton navigate={false} variant="default" label={`Connect ${ownerTag.via ?? "your wallet"}`} shortLabel="Connect" />
              )}
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-3 text-[13px]">
              <span className="flex items-center gap-2 text-muted">
                <Eye size={15} className="shrink-0" />
                {connected ? "The connected wallet does not own this position." : "Preview only. Connect the owner wallet to sign:"}
              </span>
              {!connected && <ConnectButton navigate={false} label="Connect this wallet to act" shortLabel="Connect to act" />}
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}

function Review({ p, position, symbol, isSol }: { p: ReducePrepared; position: JupiterPosition; symbol: string; isSol: boolean }) {
  const g = p.guard;
  const lamports = (v: bigint) => `${formatUnits(v, 9)} SOL`;
  const entire = p.intent.entire;
  const size = fmtUsd(Number(entire ? p.sizeUsdBefore : g.params.sizeUsdDelta) / 1e6);
  const share = entire ? 1 : Number(g.params.sizeUsdDelta) / Number(p.sizeUsdBefore);
  const payout = p.usdc ? "USDC" : symbol;
  const title = `${position.market} ${position.side === "long" ? "Long" : "Short"}`;
  return (
    <section aria-label="What you sign" className="mt-4 overflow-hidden rounded-xl bg-surface-2">
      <div className="p-3.5 text-[13px]">
        <h3 className="flex items-center gap-2 font-semibold">
          <Shield size={15} className="text-accent" /> What you sign
        </h3>
        {entire ? (
          <p className="mt-1.5 text-[15px] leading-relaxed">
            You close your whole <b>{title}</b> (<b className="num">{size}</b>) on Jupiter Perps. What is left of the collateral is paid out in{" "}
            <b>{payout}</b>
            {p.closePreview && (
              <>
                , about <b className="num">{fmtUsd(p.closePreview.receiveUsd)}</b>
                {p.usdc ? " before the swap fee" : ""}
              </>
            )}
            . This transaction cannot do anything else. If your wallet changes anything while signing, nothing is sent.
          </p>
        ) : (
          <p className="mt-1.5 text-[15px] leading-relaxed">
            You close <b className="num">{size}</b> ({fmtPct(share, 0)}) of your <b>{title}</b> on Jupiter Perps. The collateral stays in the position
            {p.preview && (
              <>
                ; the liquidation price moves to about <b className="num">{fmtPrice(p.preview.liqAfter)}</b>
              </>
            )}
            . This transaction cannot do anything else. If your wallet changes anything while signing, nothing is sent.
          </p>
        )}
        <ul className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-muted">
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
        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 pt-1 text-[13px]">
          <dt className="text-muted">Program</dt>
          <dd className="min-w-0">
            Jupiter Perps <span className="num block break-all text-[11px] text-faint">{PERPS_PROGRAM_ID}</span>
          </dd>
          <dt className="text-muted">Instruction</dt>
          <dd className="min-w-0 break-words">
            createDecreasePositionMarketRequest · {entire ? "whole position" : "collateral withdrawal 0"} · {p.usdc ? "paid in USDC (pool swap)" : "no swap"}
          </dd>
          <dt className="text-muted">Position</dt>
          <dd>
            <a className={linkClass} href={explorer("account", position.pubkey)} target="_blank" rel="noreferrer">
              {shortAddr(position.pubkey)} <External size={11} />
            </a>{" "}
            ({position.market} {position.side})
          </dd>
          <dt className="text-muted">Size to close</dt>
          <dd className="num font-semibold">{entire ? `${size} (all)` : size}</dd>
          <dt className="text-muted">Price bound</dt>
          <dd className="num">
            {position.side === "long" ? "min" : "max"} {fmtPrice(Number(g.params.priceSlippage) / 1e6)} ({fmtPct(p.slippage, p.slippage < 0.01 ? 1 : 0)} from the mark)
          </dd>
          <dt className="text-muted">Paid out</dt>
          <dd>
            {p.usdc ? "to your USDC account" : isSol ? "to your wallet as SOL" : `to your ${symbol} account`}
            {entire ? ": collateral plus PnL, less fees" : ", only if the closed part's PnL exceeds its fees"}
          </dd>
          <dt className="text-muted">Network fee</dt>
          <dd className="num">
            ≤ {lamports(p.sim.feeLamports)} · {p.sim.unitsConsumed?.toLocaleString() ?? "?"} CU used (limit {g.cuLimit.toLocaleString()})
          </dd>
          <dt className="text-muted">Rent</dt>
          <dd>≈ 0.0052 SOL, refunded when the request closes</dd>
        </dl>
        <details className="mt-3 rounded-lg bg-surface-2 px-3 py-2">
          <summary className="cursor-pointer text-[13px] font-medium text-muted">Raw transaction</summary>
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
    <a className={linkClass} href={explorer(kind, v)} target="_blank" rel="noreferrer">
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
    <LevelBox role="status" aria-live="polite" level={level} data-post-sign={k} className="mt-4 flex items-start gap-2.5 rounded-xl p-3.5 text-[13px]">
      <span className="lvl-text mt-0.5 shrink-0">
        {working ? <Spinner size={16} /> : k === "filled" ? <CheckCircle size={16} /> : k === "failed" ? <XOctagon size={16} /> : <Alert size={16} />}
      </span>
      <div className="flex min-w-0 flex-col gap-1.5">
        {k === "checking" && <p>Checking the chain for your earlier reduce {tx} ({rec.amount})… A new one is blocked until its outcome is known.</p>}
        {k === "sending" && <p>Signed bytes verified. Broadcasting {tx}… Do not sign again.</p>}
        {k === "submitted" && <p>Sent {tx}. Not yet confirmed on chain; checking. Do not sign again.</p>}
        {st?.k === "refused-checking" && (
          <p>The RPC node refused the transaction ({st.error}), so it was most likely not broadcast. Checking until it expires (about a minute). Do not sign again yet.</p>
        )}
        {st?.k === "unknown" && <p>Status unknown: {st.reason}. Still checking; do not sign again. Transaction: {tx}.</p>}
        {st?.k === "expired" && <p>Not landed: the transaction expired{st.refused ? ` (refused: ${st.refused})` : ""}. Nothing changed. You can try again.</p>}
        {st?.k === "failed" && <p className="text-danger">Landed with an error ({st.error}). The position did not change; only the network fee was charged. Tx {tx}.</p>}
        {k === "pending-keeper" && (
          <p>
            Confirmed on chain ({tx}). Jupiter&apos;s keeper executes the request, usually within seconds.{slow ? " This is taking longer than usual." : ""}
          </p>
        )}
        {st?.k === "filled" && (
          <p data-state="safe">
            <span className="state-text font-semibold">Done, confirmed on chain.</span>{" "}
            {rec.entire ? "Position closed." : <>Size <span className="num">{fmtUsd(st.before)} → {fmtUsd(st.after)}</span>.</>} Tx {tx}.
          </p>
        )}
        {k === "closed-unfilled" && (
          <p>
            Jupiter&apos;s keeper closed the request without executing it, most often because the price moved past your bound. The position did not change. Request:{" "}
            {link("account", rec.positionRequest)}.
          </p>
        )}
        {working && (k === "pending-keeper" || k === "unknown" || slow) && (
          <p className="text-[13px] text-muted">
            No cancel button: Jupiter&apos;s keeper executes or closes the request. You can close this window; a new reduce stays blocked until this one resolves.
          </p>
        )}
        {working && age > FORGET_AFTER_MS && (
          <Button variant="ghost" className="self-start text-[13px]" onClick={onForget}>
            I checked on Solscan: forget this request
          </Button>
        )}
      </div>
    </LevelBox>
  );
}

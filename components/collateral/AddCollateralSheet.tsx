"use client";
// B9: Add collateral to a Jupiter Perps position. amount -> live preview -> fresh read + build + guard + simulate ->
// review ("what you sign") -> sign in the connected wallet -> track the keeper fill.
// The sign button exists only when the connected wallet owns the position AND the guard and simulation passed.
// A pasted (not connected) wallet gets the preview and simulation, never the sign button.
import { useEffect, useMemo, useRef, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import type { JupiterPosition } from "@/lib/jupiter/positions";
import type { Custody } from "@/lib/jupiter/layout";
import { CUSTODIES } from "@/lib/jupiter/constants";
import { PERPS_PROGRAM_ID } from "@/lib/tx/constants";
import { SUPPORTED_COLLATERAL, formatUnits, parseAmount, prepareAddCollateral, previewAdd, track, type Prepared, type TrackEvent } from "@/lib/tx/flow";
import { fmtPct, fmtPrice, fmtUsd, shortAddr } from "@/lib/format";
import ConnectButton from "../wallet/ConnectButton";

const MAX_AGE_MS = 45_000;
const explorer = (kind: "tx" | "account", v: string) => `https://solscan.io/${kind}/${v}`;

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
}

type Phase = { k: "edit" } | { k: "preparing" } | { k: "ready"; p: Prepared } | { k: "error"; msg: string } | { k: "signing"; p: Prepared } | { k: "sent"; sig: string; p: Prepared; ev: TrackEvent };

export default function AddCollateralSheet({ owner, position, custody, collateralCustody, mark, collateralPrice, onClose, onDone }: Props) {
  const { publicKey, connected, sendTransaction } = useWallet();
  const { connection } = useConnection();
  const col = SUPPORTED_COLLATERAL[collateralCustody.mint];
  const [text, setText] = useState("");
  const [phase, setPhase] = useState<Phase>({ k: "edit" });
  const [now, setNow] = useState(Date.now());
  const ctrl = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const isOwner = connected && publicKey?.toBase58() === owner;

  useEffect(() => {
    input.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && phase.k !== "signing" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, phase.k]);
  useEffect(() => () => ctrl.current?.abort(), []);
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
    ctrl.current?.abort();
    ctrl.current = new AbortController();
    setPhase({ k: "preparing" });
    try {
      const { prepared } = await prepareAddCollateral({
        position: position.pubkey, custody: CUSTODIES[position.market], collateralCustody: CUSTODIES[position.collateral],
        wallet: owner, amount, mark, signal: ctrl.current.signal,
      });
      setNow(Date.now());
      setPhase({ k: "ready", p: prepared });
    } catch (e) {
      if (!ctrl.current.signal.aborted) setPhase({ k: "error", msg: e instanceof Error ? e.message : String(e) });
    }
  };

  const sign = async (p: Prepared) => {
    if (!isOwner || !p.sim.ok || Date.now() - p.preparedAt > MAX_AGE_MS) return;
    setPhase({ k: "signing", p });
    try {
      const sig = await sendTransaction(p.tx, connection, { preflightCommitment: "confirmed", maxRetries: 3 });
      const c = new AbortController();
      ctrl.current = c;
      setPhase({ k: "sent", sig, p, ev: { stage: "confirming" } });
      void track({
        signature: sig, position: position.pubkey, positionRequest: p.guard.positionRequest, collateralUsdBefore: position.core!.collateralUsd,
        signal: c.signal, onEvent: (ev) => {
          setPhase({ k: "sent", sig, p, ev });
          if (ev.stage === "filled" || ev.stage === "returned") onDone();
        },
      }).catch(() => {});
    } catch (e) {
      setPhase({ k: "error", msg: `Wallet: ${e instanceof Error ? e.message : String(e)}` });
    }
  };

  const title = `${position.market} ${position.side === "long" ? "Long" : "Short"}`;
  const stale = phase.k === "ready" && now - phase.p.preparedAt > MAX_AGE_MS;

  return (
    <div className="fixed inset-0 z-20 flex items-end justify-center bg-black/40 sm:items-center" onClick={(e) => e.target === e.currentTarget && phase.k !== "signing" && onClose()}>
      <div role="dialog" aria-modal="true" aria-labelledby="ac-title" className="max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-t border border-[var(--border)] bg-[var(--bg)] p-4 shadow-xl sm:rounded">
        <div className="flex items-start justify-between gap-2">
          <h2 id="ac-title" className="text-lg font-semibold">
            Add collateral · Jupiter {title}
          </h2>
          <button className="rounded px-2 text-xl leading-none hover:bg-[var(--surface)]" onClick={onClose} aria-label="Close" disabled={phase.k === "signing"}>
            ×
          </button>
        </div>
        <p className="mt-1 text-xs text-[var(--muted)]">
          Deposits {col?.symbol ?? "?"} into this existing position (size unchanged). One Jupiter Perps instruction; Jupiter&apos;s keeper executes it
          seconds later. <b>Not yet proven on mainnet by our build</b>: the code matches real mainnet transactions byte for byte and passes simulation,
          but no transaction from this app has landed yet.
        </p>

        {!col && <p className="mt-3 text-sm text-[var(--liquidated)]">This position&apos;s collateral token is not supported (SOL, USDC, USDT only).</p>}
        {!position.core && <p className="mt-3 text-sm text-[var(--liquidated)]">Exact on-chain data unavailable (API fallback): cannot build safely.</p>}

        {col && position.core && (
          <>
            <div className="mt-4 flex flex-col gap-1">
              <label htmlFor="ac-amount" className="text-sm font-medium">
                Amount ({col.symbol})
              </label>
              <div className="flex gap-2">
                <input
                  id="ac-amount"
                  ref={input}
                  inputMode="decimal"
                  autoComplete="off"
                  className="num min-w-0 flex-1 rounded border border-[var(--border)] bg-[var(--bg)] px-3 py-2"
                  placeholder={col.symbol === "SOL" ? "0.1" : "10"}
                  value={text}
                  onChange={(e) => {
                    setText(e.target.value);
                    if (phase.k !== "edit" && phase.k !== "preparing") setPhase({ k: "edit" });
                  }}
                  aria-invalid={text !== "" && amount === null}
                  disabled={phase.k === "signing" || phase.k === "sent"}
                />
                <button
                  className="rounded bg-[var(--accent)] px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
                  onClick={prepare}
                  disabled={!amount || amount <= 0n || phase.k === "preparing" || phase.k === "signing" || phase.k === "sent"}
                >
                  {phase.k === "preparing" ? "Checking…" : "Check & simulate"}
                </button>
              </div>
              {text !== "" && amount === null && <p className="text-xs text-[var(--liquidated)]">Enter a number with at most {col.decimals} decimals.</p>}
            </div>

            <dl className="num mt-4 grid grid-cols-[auto_1fr_1fr] gap-x-3 gap-y-1 text-sm" aria-label="Preview">
              <dt />
              <dd className="text-right text-xs text-[var(--muted)]">now</dd>
              <dd className="text-right text-xs text-[var(--muted)]">after (≈)</dd>
              <dt className="text-[var(--muted)]">Liquidation price</dt>
              <dd className="text-right">{fmtPrice(position.liquidationPrice)}</dd>
              <dd className="text-right font-semibold">{preview ? fmtPrice(preview.liqAfter) : "—"}</dd>
              <dt className="text-[var(--muted)]">Distance</dt>
              <dd className="text-right">{preview ? fmtPct(preview.distBefore) : "—"}</dd>
              <dd className="text-right font-semibold">{preview ? fmtPct(preview.distAfter) : "—"}</dd>
              <dt className="text-[var(--muted)]">Collateral</dt>
              <dd className="text-right">{fmtUsd(position.collateralUsd)}</dd>
              <dd className="text-right">{preview ? fmtUsd(preview.collateralAfterUsd) : "—"}</dd>
              <dt className="text-[var(--muted)]">Leverage</dt>
              <dd className="text-right">{(position.sizeUsd / position.collateralUsd).toFixed(2)}×</dd>
              <dd className="text-right">{preview ? `${preview.leverageAfter.toFixed(2)}×` : "—"}</dd>
            </dl>
            <p className="mt-1 text-xs text-[var(--muted)]">
              ≈: the keeper credits {col.symbol} at the oracle price when it executes{col.symbol === "SOL" ? ` (preview uses ${fmtPrice(collateralPrice)})` : " (≈ $1)"}.
            </p>
          </>
        )}

        {phase.k === "error" && (
          <p role="alert" className="mt-3 rounded border border-[var(--liquidated)] p-2 text-sm text-[var(--liquidated)]">
            {phase.msg}
          </p>
        )}

        {(phase.k === "ready" || phase.k === "signing" || phase.k === "sent") && <Review p={phase.p} position={position} symbol={col!.symbol} decimals={col!.decimals} />}

        {phase.k === "ready" && (
          <div className="mt-4 flex flex-col gap-2">
            {!phase.p.sim.ok ? (
              <p className="text-sm text-[var(--liquidated)]">Simulation failed, so signing is not offered: {phase.p.sim.error}</p>
            ) : stale ? (
              <button className="rounded border border-[var(--border)] px-3 py-2 text-sm" onClick={prepare}>
                Prepared {Math.round((now - phase.p.preparedAt) / 1000)} s ago: re-check
              </button>
            ) : isOwner ? (
              <button className="rounded bg-[var(--accent)] px-3 py-2 font-medium text-white" onClick={() => sign(phase.p)}>
                Sign in wallet
              </button>
            ) : (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="text-[var(--muted)]">
                  {connected ? "The connected wallet does not own this position." : "Preview only. Connect the owner wallet to sign:"}
                </span>
                {!connected && <ConnectButton navigate={false} />}
              </div>
            )}
          </div>
        )}
        {phase.k === "signing" && <p className="mt-3 text-sm">Waiting for your wallet… check the wallet window (it shows its own simulation too).</p>}
        {phase.k === "sent" && <Status sig={phase.sig} ev={phase.ev} p={phase.p} />}
      </div>
    </div>
  );
}

function Review({ p, position, symbol, decimals }: { p: Prepared; position: JupiterPosition; symbol: string; decimals: number }) {
  const g = p.guard;
  const lamports = (v: bigint) => `${formatUnits(v, 9)} SOL`;
  return (
    <section aria-label="What you sign" className="mt-4 rounded border border-[var(--border)] p-3 text-sm">
      <h3 className="font-semibold">What you sign</h3>
      <ul className="mt-1 flex flex-col gap-0.5 text-xs text-[var(--muted)]">
        <li>✓ Fresh position read · ✓ Instruction allow-list (guard) passed · {p.sim.ok ? "✓ Simulation succeeded" : "✗ Simulation failed"}</li>
      </ul>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        <dt className="text-[var(--muted)]">Program</dt>
        <dd>
          Jupiter Perps <span className="num break-all text-xs">{PERPS_PROGRAM_ID}</span>
        </dd>
        <dt className="text-[var(--muted)]">Instruction</dt>
        <dd>createIncreasePositionMarketRequest · size change 0 (collateral only) · no swap</dd>
        <dt className="text-[var(--muted)]">Position</dt>
        <dd>
          <a className="num underline" href={explorer("account", position.pubkey)} target="_blank" rel="noreferrer">
            {shortAddr(position.pubkey)}
          </a>{" "}
          ({position.market} {position.side})
        </dd>
        <dt className="text-[var(--muted)]">Amount</dt>
        <dd className="num font-semibold">
          {formatUnits(g.params.collateralTokenDelta, decimals)} {symbol}
        </dd>
        <dt className="text-[var(--muted)]">Funds go to</dt>
        <dd>
          the request escrow{" "}
          <a className="num underline" href={explorer("account", g.positionRequestAta)} target="_blank" rel="noreferrer">
            {shortAddr(g.positionRequestAta)}
          </a>{" "}
          (owned by request {shortAddr(g.positionRequest)}) until Jupiter&apos;s keeper executes; if it rejects, the keeper returns them.
        </dd>
        <dt className="text-[var(--muted)]">Price bound</dt>
        <dd className="num">
          {position.side === "long" ? "max" : "min"} {fmtPrice(Number(g.params.priceSlippage) / 1e6)}
        </dd>
        <dt className="text-[var(--muted)]">Network fee</dt>
        <dd className="num">
          ≤ {lamports(p.sim.feeLamports)} · {p.sim.unitsConsumed?.toLocaleString() ?? "?"} CU used (limit {g.cuLimit.toLocaleString()})
        </dd>
        <dt className="text-[var(--muted)]">Rent</dt>
        <dd>≈ 0.0037 SOL for the request accounts, refunded to you when the keeper closes the request</dd>
        {g.path === "sol" && (
          <>
            <dt className="text-[var(--muted)]">wSOL</dt>
            <dd>SOL is wrapped in your own wSOL account and that account is closed afterwards (any wSOL you held there comes back as SOL).</dd>
          </>
        )}
      </dl>
      <details className="mt-2">
        <summary className="cursor-pointer text-xs text-[var(--muted)]">Raw transaction</summary>
        <ol className="num mt-1 list-decimal pl-5 text-xs">
          {g.message.instructions.map((ix, i) => (
            <li key={i} className="break-all">
              {g.kinds[i].kind} · {ix.programId}
              <ul className="pl-3 text-[var(--muted)]">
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
        <p className="num mt-1 break-all text-xs text-[var(--muted)]">base64: {p.base64}</p>
        {!p.sim.ok && (
          <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap text-xs">{p.sim.logs.slice(-12).join("\n")}</pre>
        )}
      </details>
    </section>
  );
}

function Status({ sig, ev, p }: { sig: string; ev: TrackEvent; p: Prepared }) {
  const link = (
    <a className="num underline" href={explorer("tx", sig)} target="_blank" rel="noreferrer">
      {shortAddr(sig)}
    </a>
  );
  return (
    <div role="status" className="mt-4 rounded border border-[var(--border)] p-3 text-sm">
      {ev.stage === "confirming" && <p>Sent {link}. Waiting for confirmation…</p>}
      {ev.stage === "failed" && <p className="text-[var(--liquidated)]">Transaction {link} failed on chain: {ev.error}</p>}
      {ev.stage === "waiting-keeper" && <p>Confirmed {link}. Waiting for Jupiter&apos;s keeper to execute the request (usually seconds)…</p>}
      {ev.stage === "filled" && (
        <p data-state="safe">
          <span className="state-text font-semibold">Done.</span> Collateral {fmtUsd(ev.collateralUsdBefore)} → {fmtUsd(ev.collateralUsdAfter)}. Tx {link}.
        </p>
      )}
      {ev.stage === "returned" && <p>The keeper closed the request without executing it; your tokens and rent were returned. Tx {link}.</p>}
      {ev.stage === "pending-timeout" && (
        <p>
          Request submitted ({link}); Jupiter&apos;s keeper has not executed it within 60 s. Funds are in the request escrow{" "}
          <a className="underline" href={explorer("account", p.guard.positionRequest)} target="_blank" rel="noreferrer">
            {shortAddr(p.guard.positionRequest)}
          </a>{" "}
          until it does or closes it.
        </p>
      )}
    </div>
  );
}


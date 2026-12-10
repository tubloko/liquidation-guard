"use client";
// Add margin or reduce a Hyperliquid position from the owner's own EVM wallet (docs/hyperliquid-actions.md). Fresh read
// -> amount or size -> build + guard -> "What you sign" -> the wallet signs typed data -> the signature must recover to
// the owner over the exact shown action -> POST to Hyperliquid -> the position re-read. Loaded only when opened
// (next/dynamic in the cockpit). The sign button exists only for the owner's connected account. Orders and margin
// changes: the wallet signs them itself when it can; MetaMask / Rabby cannot (chain 1337), so their wallet approves a
// one-time key made for this review, shown in "What you sign" first (packages/core/src/hyperliquid/act/agent.ts). The key is in
// memory only, signs once and is wiped after use, on error, on edit, on close and when the tab is hidden.
import { useEffect, useMemo, useRef, useState } from "react";
import type { CockpitRow } from "@/lib/multi/merge";
import type { WalletTag } from "@/lib/watchlist/types";
import { trackAction } from "@/lib/metrics/client";
import { fmtPct, fmtPrice, fmtUsd } from "@/lib/format";
import { tradeUrl } from "@/lib/hyperliquid/rows";
import { readFresh, sendAction, track, type HlFresh, type SendOutcome } from "@/lib/hyperliquid/act/exchange";
import { addIsolatedMargin, nextNonce, priceWire, reduceOrder, sizeWire, toPerpTransfer, type HlAction } from "@kroklabs/core/hyperliquid/act/build";
import { addForDistance, afterAdd, afterReduce, BASE_TAKER, boundPrice, BOUNDS, DEFAULT_BOUND, distanceOf, reduceForDistance, type HlAfter } from "@kroklabs/core/hyperliquid/act/math";
import { prepare, verifySigned, type Intent, type Prepared } from "@kroklabs/core/hyperliquid/act/guard";
import { AGENT_NAME, OneTimeKey, ONE_TIME_KEY_ENABLED, signL1 } from "@kroklabs/core/hyperliquid/act/agent";
import { toHex, typedDataDigest } from "@kroklabs/core/hyperliquid/act/sign";
import { evmChainId, isChainMismatch, signTypedDataEvm, walletError } from "@/lib/wallet/evm";
import { useEvmWallet } from "@/lib/hooks/useEvmWallet";
import type { HlPosition } from "@/lib/hyperliquid/api";
import EvmConnect from "../wallet/EvmConnect";
import { SwitchPrompt } from "../wallet/WalletPrompts";
import LiqSide from "./LiqSide";
import { Alert, ArrowRight, Check, CheckCircle, External, Eye, Lock, Shield, Spinner, XOctagon } from "@/components/ui/icons";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Sheet } from "@/components/ui/Sheet";
import { ChipButton, Field, LevelBox, Segmented, Tile, ToggleChip } from "@/components/ui/primitives";
import LiqCostLine from "@/components/ui/LiqCostLine";

export type HyperliquidAction = "add" | "reduce";
const MAX_AGE_MS = 45_000;
const EXPIRES_MS = 90_000;
const TARGETS = [0.1, 0.2, 0.3];
const FRACTIONS = [0.25, 0.5, 0.75, 1];

export interface Props {
  row: CockpitRow;
  action: HyperliquidAction;
  onAction: (a: HyperliquidAction) => void;
  onClose: () => void;
  onDone: () => void;
  ownerTag?: WalletTag;
  /** Starting value of the action's field (a de-risk line's amount): USD to add, or coins to close. */
  initial?: number;
}

type Phase =
  | { k: "edit" }
  | { k: "preparing" }
  | { k: "ready"; p: Prepared; note?: string; key: OneTimeKey | null }
  | { k: "error"; msg: string; mismatch?: boolean }
  | { k: "signing"; p: Prepared; key: OneTimeKey | null }
  | { k: "sent"; p: Prepared; key: OneTimeKey | null; out: SendOutcome | null; after: HlPosition | null | "unchanged" | "reading"; via?: "wallet" | "one-time key" };

/** Wallets (EIP-6963 id) that refused Hyperliquid's chain-1337 signature in this tab: go straight to the one-time key. */
const refuses1337 = new Set<string>();

const coinOf = (row: CockpitRow) => row.venueId.slice(3);
const tokens = (n: number) => n.toLocaleString("en-US", { maximumSignificantDigits: 6 });

export default function HyperliquidActionSheet({ row, action, onAction, onClose, onDone, ownerTag, initial }: Props) {
  const owner = row.owner;
  const coin = coinOf(row);
  const evm = useEvmWallet();
  const connected = evm.active?.address ?? null;
  const isOwner = connected === owner;
  const mustSwitch = !isOwner && ownerTag?.access === "mine";

  useEffect(() => trackAction("hyperliquid.preview"), []);

  const [fresh, setFresh] = useState<HlFresh | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [text, setText] = useState(action === "add" && initial ? initial.toFixed(2) : "");
  const [closeSz, setCloseSz] = useState<number | null>(action === "reduce" && initial ? initial : null);
  const [bound, setBound] = useState(DEFAULT_BOUND);
  const [phase, setPhase] = useState<Phase>({ k: "edit" });
  const [now, setNow] = useState(Date.now());
  const ctrl = useRef<AbortController | null>(null);
  // The one-time key of the current review (if any). Wiped whenever the review it belongs to ends.
  const keyRef = useRef<OneTimeKey | null>(null);
  const dropKey = () => {
    keyRef.current?.wipe();
    keyRef.current = null;
  };

  const load = () => {
    setLoadErr(null);
    readFresh(owner, coin).then(setFresh, (e) => setLoadErr(e instanceof Error ? e.message : String(e)));
  };
  useEffect(() => {
    load();
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    // A hidden tab drops an unsigned review's key (a review in the wallet keeps it: signL1 wipes it when it returns).
    const onVis = () => {
      if (document.visibilityState !== "hidden" || !keyRef.current) return;
      dropKey();
      setPhase((ph) => (ph.k === "ready" ? { k: "edit" } : ph));
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      document.body.style.overflow = prev;
      document.removeEventListener("visibilitychange", onVis);
      ctrl.current?.abort();
      dropKey();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [owner, coin]);
  const busy = phase.k === "preparing" || phase.k === "signing" || (phase.k === "sent" && (phase.out === null || phase.after === "reading"));
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !busy && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, busy]);
  useEffect(() => {
    if (phase.k !== "ready") return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [phase.k]);
  const edit = () => (phase.k === "ready" || phase.k === "error" || (phase.k === "sent" && !busy)) && (dropKey(), setPhase({ k: "edit" }));

  const pos = fresh?.pos ?? null;
  const fee = fresh?.takerFee ?? BASE_TAKER;
  const distNow = pos ? distanceOf(pos.side, pos.mark, pos.liq) : null;

  // ---- add margin: isolated → updateIsolatedMargin; cross → spot USDC to perps (standard accounts, main dex only).
  const addKind: "isolated" | "toPerp" | null = !fresh ? null : fresh.pos.margin === "isolated" ? "isolated" : fresh.dex === "" && fresh.mode === "standard" && (fresh.spotUsdc ?? 0) >= 0.01 ? "toPerp" : null;
  // Isolated margin comes from the perps balance; on a unified / portfolio-margin account, from the shared USDC balance.
  const unified = fresh?.mode === "unified" || fresh?.mode === "portfolio";
  const addMax = !fresh ? 0 : addKind === "isolated" ? (unified ? fresh.spotUsdc ?? 0 : fresh.withdrawable) : addKind === "toPerp" ? fresh.spotUsdc ?? 0 : 0;
  const crossWhy = !fresh || addKind ? null : unified ? "Your spot USDC already backs this position. To add margin, deposit USDC on Hyperliquid." : fresh.dex ? "This market's margin is held on its own dex. Move USDC to it on Hyperliquid." : "No free USDC in your spot balance. To add margin, deposit USDC on Hyperliquid.";
  const usd = /^\d+(\.\d{0,6})?$|^\.\d{1,6}$/.test(text.trim()) ? Number(text) : null;
  const usdOk = usd !== null && usd > 0 && usd <= addMax + 1e-9;

  // ---- reduce: reduce-only IOC at no worse than mark ± bound.
  const closed = pos && closeSz !== null && fresh ? Number(sizeWire(Math.min(closeSz, pos.size), fresh.szDecimals)) : null;
  const notional = pos && closed ? closed * pos.mark : 0;
  const worst = pos ? boundPrice(pos.side, pos.mark, bound) : null;

  const after: HlAfter | null = useMemo(() => {
    if (!pos) return null;
    if (action === "add") return usd !== null && usd > 0 && addKind ? afterAdd(pos, usd) : null;
    return closed ? afterReduce(pos, closed, fee) : null;
  }, [pos, action, usd, addKind, closed, fee]);

  const build = (f: HlFresh, chainIdHex: string): { intent: Intent; act: HlAction; l1: boolean } | null => {
    const p = f.pos;
    if (action === "add") {
      if (!usdOk || usd === null) return null;
      if (addKind === "isolated") return { intent: { kind: "addIsolated", owner, asset: f.asset, margin: p.margin, usd }, act: addIsolatedMargin(f.asset, usd), l1: true };
      if (addKind === "toPerp") return { intent: { kind: "toPerp", owner, usd, chainIdHex, mainnet: true }, act: toPerpTransfer(usd, chainIdHex, true, 0), l1: false };
      return null;
    }
    if (!closed || closed <= 0) return null;
    const size = Math.min(closed, p.size);
    const sz = sizeWire(size, f.szDecimals);
    return {
      intent: { kind: "reduce", owner, asset: f.asset, positionSide: p.side, positionSize: p.size, mark: p.mark, szDecimals: f.szDecimals, size: Number(sz), bound },
      act: reduceOrder({ asset: f.asset, positionSide: p.side, price: priceWire(boundPrice(p.side, p.mark, bound), f.szDecimals), size: sz }),
      l1: true,
    };
  };

  const review = async (chainOverride?: string, note?: string) => {
    ctrl.current?.abort();
    ctrl.current = new AbortController();
    dropKey();
    setPhase({ k: "preparing" });
    try {
      const f = await readFresh(owner, coin, ctrl.current.signal);
      setFresh(f);
      const chain = chainOverride ?? evm.active?.chainId ?? "0xa4b1";
      const b = build(f, chain);
      if (!b) throw new Error("The position changed. Check the amount and try again.");
      const nonce = nextNonce();
      const act = b.act.type === "usdClassTransfer" ? { ...b.act, nonce } : b.act;
      const p = prepare(b.intent, act, { nonce, expiresAfter: b.l1 ? nonce + EXPIRES_MS : null, mainnet: true });
      // Orders and margin changes: a fresh one-time key and its approval, shown before the wallet opens. Never reused.
      const key = b.l1 && ONE_TIME_KEY_ENABLED ? new OneTimeKey(chain, true, nextNonce()) : null;
      keyRef.current = key;
      setNow(Date.now());
      setPhase({ k: "ready", p, note, key });
      trackAction("hyperliquid.simulate");
    } catch (e) {
      if (!ctrl.current.signal.aborted) (dropKey(), setPhase({ k: "error", msg: e instanceof Error ? e.message : String(e) }));
    }
  };

  const sign = async (p: Prepared, key: OneTimeKey | null) => {
    if (!isOwner || !connected || Date.now() - p.preparedAt > MAX_AGE_MS) return;
    if (p.action.type === "usdClassTransfer") {
      // Wallets sign typed data only for their active network: the transfer must name that network.
      let chain: string;
      try {
        chain = await evmChainId();
      } catch (e) {
        return setPhase({ k: "error", msg: walletError(e) });
      }
      if (p.intent.kind === "toPerp" && chain !== p.intent.chainIdHex) return review(chain, "Your wallet's network changed. Review again.");
    }
    setPhase({ k: "signing", p, key });
    let body: string;
    let via: "wallet" | "one-time key" = "wallet";
    const walletId = evm.active?.id ?? "";
    try {
      if (p.action.type !== "usdClassTransfer") {
        const r = await signL1(p, owner, connected, key, {
          walletSign: (json) => signTypedDataEvm(owner, json),
          chainId: evmChainId,
          send: (b) => sendAction(b),
          isChainMismatch: (e) => isChainMismatch(walletError(e)),
          skipDirect: refuses1337.has(walletId),
        });
        body = r.body;
        via = r.via;
        if (via === "one-time key") refuses1337.add(walletId);
      } else {
        const sig = await signTypedDataEvm(owner, p.typedJson);
        body = verifySigned(p, sig, connected).body;
      }
    } catch (e) {
      dropKey();
      const msg = walletError(e);
      return setPhase({ k: "error", msg: isChainMismatch(msg) ? msg : `${msg}${/(not|Nothing was) sent/.test(msg) ? "" : " Nothing was sent."}`, mismatch: isChainMismatch(msg) });
    } finally {
      // signL1 wiped it already; this also covers the transfer path and any early return.
      key?.wipe();
    }
    keyRef.current = null;
    trackAction("hyperliquid.sign");
    setPhase({ k: "sent", p, key, out: null, after: "reading", via });
    const out = await sendAction(body);
    const ok = out.k === "filled" || out.k === "accepted";
    setPhase({ k: "sent", p, key, out, after: ok ? "reading" : null, via });
    if (!ok || !fresh) return;
    const a = await track(owner, coin, fresh.position);
    setPhase({ k: "sent", p, key, out, after: a, via });
    onDone();
  };

  const reviewRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (phase.k === "ready" || phase.k === "error") reviewRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [phase.k]);
  const stale = phase.k === "ready" && now - phase.p.preparedAt > MAX_AGE_MS;
  const canReview = !!fresh && (action === "add" ? usdOk && !!addKind : !!closed && closed > 0);

  return (
    <Sheet
      labelledBy="hl-title"
      onClose={onClose}
      locked={phase.k === "signing"}
      data-testid="hl-action-sheet"
      heading={
        <>
          <h2 id="hl-title" className="text-[20px] font-semibold tracking-tight">
            Hyperliquid · {row.market} {row.side}
          </h2>
          <p className="text-[13px] text-muted">{row.account}</p>
        </>
      }
    >
      <div className="mt-3 px-4 sm:px-5">
        <Segmented
          mode="tabs"
          label="Action"
          value={action}
          disabled={busy}
          onChange={(v) => v !== action && (onAction(v), dropKey(), setPhase({ k: "edit" }))}
          options={[
            { value: "add", label: "Add margin" },
            { value: "reduce", label: "Reduce" },
          ]}
        />
      </div>
      <div className="flex-1 overflow-y-auto px-4 pb-4 pt-3 sm:px-5 sm:pb-5">
        <p className="flex items-start gap-2 rounded-lg bg-surface-2 p-2.5 text-[13px] leading-relaxed">
          <Alert size={14} className="mt-0.5 shrink-0 text-watch" />
          <span>
            <b>Not yet proven on mainnet</b>: signatures accepted on Hyperliquid testnet; no action from this app has run on mainnet yet.
          </span>
        </p>
        <p className="mt-2 text-[13px] text-muted">Hyperliquid is not available in restricted regions; you&apos;re responsible for using it lawfully.</p>
        <LiqCostLine cost={row.liqCost} className="mt-3" />

        {!fresh && !loadErr && (
          <p className="mt-4 flex items-center gap-2 text-[13px] text-muted" role="status">
            <Spinner size={13} /> Reading the position
          </p>
        )}
        {loadErr && (
          <p role="alert" className="mt-4 flex flex-wrap items-center gap-2 text-[13px] text-danger">
            <XOctagon size={15} /> Could not read Hyperliquid. {loadErr}
            <Button size="sm" onClick={load}>
              Retry
            </Button>
          </p>
        )}

        {fresh && pos && (
          <>
            {action === "add" ? (
              addKind ? (
                <div className="mt-4 flex flex-col gap-1.5">
                  <label htmlFor="hl-amount" className="flex flex-wrap items-baseline justify-between gap-2 text-[13px] font-medium">
                    <span>{addKind === "isolated" ? "Add to isolated margin (USDC)" : "Move USDC from spot to perps"}</span>
                    <span className="num text-[11px] font-normal text-muted">available {fmtUsd(addMax)}</span>
                  </label>
                  <Field
                    id="hl-amount"
                    inputMode="decimal"
                    autoComplete="off"
                    className="num text-[20px]"
                    placeholder="0"
                    value={text}
                    onChange={(e) => (setText(e.target.value), edit())}
                    aria-invalid={text !== "" && !usdOk}
                    disabled={busy}
                  />
                  <div className="flex flex-wrap gap-1.5">
                    {TARGETS.map((t) => {
                      const need = addForDistance(pos, t);
                      if (need === null || need <= 0 || need > addMax) return null;
                      return (
                        <ChipButton key={t} disabled={busy} onClick={() => (setText((Math.ceil(need * 100) / 100).toFixed(2)), edit())}>
                          To {fmtPct(t, 0)} · {fmtUsd(need)}
                        </ChipButton>
                      );
                    })}
                    {addMax > 0 && (
                      <ChipButton disabled={busy} onClick={() => (setText((Math.floor(addMax * 100) / 100).toFixed(2)), edit())}>
                        Max
                      </ChipButton>
                    )}
                  </div>
                  {addMax < 0.01 ? <p className="text-[13px] text-watch">No free USDC to add. Deposit on Hyperliquid first.</p> : text !== "" && !usdOk && <p className="text-[13px] text-danger">Enter an amount up to {fmtUsd(addMax)}.</p>}
                  {addKind === "toPerp" && <p className="text-[13px] text-muted">Cross margin: the whole perps balance backs this position.</p>}
                </div>
              ) : (
                <p className="mt-4 flex flex-wrap items-start gap-2 text-[13px]" role="note">
                  <Alert size={14} className="mt-0.5 shrink-0 text-watch" /> {crossWhy}
                  <ButtonLink size="sm" href={tradeUrl(coin)} target="_blank" rel="noreferrer">
                    <External size={13} /> Hyperliquid
                  </ButtonLink>
                </p>
              )
            ) : (
              <div className="mt-4 flex flex-col gap-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2 text-[13px]">
                  <span className="font-medium">Close part of the size</span>
                  <span className="num text-[11px] text-muted">
                    size {tokens(pos.size)} {row.market}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {FRACTIONS.map((f) => (
                    <ToggleChip key={f} disabled={busy} onClick={() => (setCloseSz(pos.size * f), edit())} pressed={closeSz !== null && Math.abs(closeSz - pos.size * f) < 1e-12}>
                      {f === 1 ? "Close all" : fmtPct(f, 0)}
                    </ToggleChip>
                  ))}
                  {pos.margin === "cross" &&
                    TARGETS.map((t) => {
                      const c = reduceForDistance(pos, t, fee);
                      if (c === null || c <= 0 || c >= pos.size) return null;
                      return (
                        <ChipButton key={t} disabled={busy} onClick={() => (setCloseSz(c), edit())}>
                          To {fmtPct(t, 0)}
                        </ChipButton>
                      );
                    })}
                </div>
                {pos.margin === "isolated" && <p className="text-[13px] text-muted">Reducing an isolated position barely moves its liq. price. Add margin moves it.</p>}
                <div className="flex flex-wrap items-center gap-2 text-[13px]">
                  <span className="text-muted">Worst price</span>
                  <Segmented mode="pressed" label="Price bound" value={bound} disabled={busy} options={BOUNDS.map((b) => ({ value: b, label: fmtPct(b, b < 0.01 ? 1 : 0) }))} onChange={(b) => (setBound(b), edit())} />
                </div>
                {closed !== null && closed > 0 && (
                  <p className="num text-[13px]" data-testid="hl-reduce-line">
                    {pos.side === "long" ? "Sell" : "Buy"} {exact(sizeWire(closed, fresh.szDecimals))} {row.market} ≈ {fmtUsd(notional)} at no worse than {fmtPrice(worst)} · fee ≈ {fmtUsd(notional * fee)} ({fmtPct(fee, 3)}
                    {fresh.takerFee === null ? ", base rate" : ""})
                  </p>
                )}
                {closed !== null && closed > 0 && notional < 10 && closed < pos.size && <p className="text-[13px] text-watch">Hyperliquid refuses orders under $10.</p>}
              </div>
            )}

            <Tile aria-label="Preview" as="section" className="mt-4 grid grid-cols-[1fr_auto_1fr] items-center gap-3 p-3.5">
              <LiqSide title="Now" liq={pos.liq} dist={distNow} />
              <ArrowRight size={18} className={after ? "text-accent" : "text-faint"} />
              <LiqSide title={after?.size === 0 ? "After · closed" : "After (≈)"} liq={after?.liq ?? null} dist={after?.distance ?? null} strong />
            </Tile>
            {row.unverified && <p className="mt-2 text-[13px] text-watch">Portfolio margin: the price after is an estimate.</p>}
            {pos.margin === "cross" && <p className="mt-2 text-[13px] text-muted">Cross: assumes your other positions stay where they are.</p>}

            {phase.k === "edit" || phase.k === "error" ? (
              <Button variant="primary" size="lg" className="mt-4 w-full" onClick={() => void review()} disabled={!canReview || busy}>
                Review
              </Button>
            ) : null}
          </>
        )}

        {phase.k === "preparing" && (
          <ul className="mt-4 flex flex-col gap-1.5 text-[13px] text-muted" role="status">
            {["Reading the position", "Building the action", "Checking every field"].map((t) => (
              <li key={t} className="flex items-center gap-2">
                <Spinner size={13} /> {t}
              </li>
            ))}
          </ul>
        )}
        <div ref={reviewRef} className="scroll-mt-2" />
        {phase.k === "error" && (
          <LevelBox role="alert" level="danger" className="mt-4 flex flex-col gap-2 rounded-lg p-3 text-[13px]">
            <p className="flex items-start gap-2">
              <Alert size={16} className="lvl-text mt-0.5 shrink-0" />
              <span>
                {phase.mismatch
                  ? `${evm.active?.name ?? "This wallet"} signs only for its current network. Hyperliquid orders and margin changes use network 1337, which it refuses. Nothing was sent.`
                  : phase.msg}
              </span>
            </p>
            {phase.mismatch && (
              <ButtonLink size="sm" className="self-start" href={tradeUrl(coin)} target="_blank" rel="noreferrer">
                <External size={13} /> Do it on Hyperliquid
              </ButtonLink>
            )}
          </LevelBox>
        )}
        {(phase.k === "ready" || phase.k === "signing" || phase.k === "sent") && <Review p={phase.p} row={row} note={phase.k === "ready" ? phase.note : undefined} unified={unified} k={phase.key} direct={!refuses1337.has(evm.active?.id ?? "")} />}
        {phase.k === "sent" && <Result out={phase.out} after={phase.after} coin={coin} />}
      </div>

      {(phase.k === "ready" || phase.k === "signing") && (
        <div className="shrink-0 bg-surface px-4 py-3 sm:px-5">
          {phase.k === "signing" ? (
            <p className="flex items-center gap-2 text-[13px]">
              <Spinner size={15} /> Waiting for your wallet… Nothing is sent until the signature is checked.
            </p>
          ) : stale ? (
            <Button size="lg" className="w-full" onClick={() => void review()}>
              Prepared {Math.round((now - phase.p.preparedAt) / 1000)} s ago: re-check
            </Button>
          ) : isOwner ? (
            <Button variant="primary" size="lg" className="w-full" onClick={() => void sign(phase.p, phase.key)}>
              <Lock size={16} /> Sign in wallet
            </Button>
          ) : mustSwitch && ownerTag ? (
            <div className="flex flex-col gap-2">
              <SwitchPrompt wallet={ownerTag} state={connected ? "wrong-account" : "waiting"} currentAddress={connected ?? undefined} />
              {!connected && <EvmConnect />}
            </div>
          ) : (
            <div className="flex flex-col gap-2 text-[13px]">
              <span className="flex items-center gap-2 text-muted">
                <Eye size={15} className="shrink-0" />
                {connected ? "The connected wallet does not own this position." : "Preview only. Connect the owner wallet to sign:"}
              </span>
              <EvmConnect />
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}

const exact = (v: string) => Number(v).toLocaleString("en-US", { maximumFractionDigits: 8 });

function plainWords(p: Prepared, row: CockpitRow, unified: boolean): string {
  const a = p.action;
  if (a.type === "order") {
    const o = a.orders[0];
    return `You ${o.b ? "buy" : "sell"} ${exact(o.s)} ${row.market}, reduce-only, at no worse than $${exact(o.p)}. What does not fill at once is cancelled.`;
  }
  if (a.type === "updateIsolatedMargin") return `You move ${fmtUsd(a.ntli / 1e6)} from your ${unified ? "USDC" : "perps"} balance into this position's isolated margin.`;
  return `You move ${fmtUsd(Number(a.amount))} USDC from your spot balance to your perps balance.`;
}

function Review({ p, row, note, unified, k, direct }: { p: Prepared; row: CockpitRow; note?: string; unified: boolean; k: OneTimeKey | null; direct: boolean }) {
  const l1 = p.action.type !== "usdClassTransfer";
  return (
    <section aria-label="What you sign" className="mt-4 overflow-hidden rounded-xl bg-surface-2">
      <div className="p-3.5 text-[13px]">
        <h3 className="flex items-center gap-2 font-semibold">
          <Shield size={15} className="text-accent" /> What you sign
        </h3>
        {note && <p className="mt-1.5 text-watch">{note}</p>}
        <p className="mt-1.5 text-[15px] leading-relaxed" data-testid="hl-what">
          {plainWords(p, row, unified)}
        </p>
        <ul className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-muted">
          <li className="flex items-center gap-1.5">
            <Check size={13} className="text-safe" strokeWidth={2.5} /> Fresh position read
          </li>
          <li className="flex items-center gap-1.5">
            <Check size={13} className="text-safe" strokeWidth={2.5} /> Every field checked
          </li>
          <li className="flex items-center gap-1.5">
            <Check size={13} className="text-safe" strokeWidth={2.5} /> No builder fee
          </li>
        </ul>
        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 pt-1 text-[13px]">
          <dt className="text-muted">Signed as</dt>
          <dd className="min-w-0 break-words">
            {l1 ? "Hyperliquid action hash (Exchange, network 1337)" : `Hyperliquid transfer (network ${p.typed.domain.chainId}, your wallet's)`}
          </dd>
          {l1 && (
            <>
              <dt className="text-muted">Your wallet shows</dt>
              <dd className="min-w-0">
                <span className="num block break-all text-[11px]">connectionId {String(p.typed.message.connectionId)}</span>
                <span className="text-muted">the hash of the action below; the signature is checked against it before sending.</span>
              </dd>
              <dt className="text-muted">Expires</dt>
              <dd className="num">{p.expiresAfter ? `${Math.round((p.expiresAfter - p.nonce) / 1000)} s after signing starts` : "—"}</dd>
            </>
          )}
          <dt className="text-muted">Sent to</dt>
          <dd>Hyperliquid, from this browser</dd>
        </dl>
        {k && (
          <div className="mt-3 flex flex-col gap-1.5" data-testid="hl-one-time-key">
            <p className="flex items-start gap-2 font-medium">
              <Lock size={13} className="mt-0.5 shrink-0 text-accent" />
              <span>
                {direct ? "MetaMask and Rabby cannot sign this directly. " : ""}Your wallet approves a temporary key for 10 minutes; it signs only this {p.action.type === "order" ? "order" : "margin change"} and is deleted. Hyperliquid&apos;s own app works the same way.
              </span>
            </p>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[13px]">
              <dt className="text-muted">Approve</dt>
              <dd className="min-w-0 break-words">
                key <span className="num">{k.address.slice(0, 6)}…{k.address.slice(-4)}</span>, named &ldquo;{AGENT_NAME}&rdquo;, valid until <span className="num">{new Date(k.until).toLocaleTimeString("en-GB")}</span> (10 min)
              </dd>
              <dt className="text-muted">It cannot</dt>
              <dd>withdraw or send funds to another address</dd>
            </dl>
          </div>
        )}
        <details className="mt-3 rounded-lg bg-surface-2 px-3 py-2">
          <summary className="cursor-pointer text-[13px] font-medium text-muted">Exact data</summary>
          <p className="mt-2 text-[11px] text-faint">Action · nonce {p.nonce}</p>
          <pre className="num mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all text-[11px]">{JSON.stringify(p.action, null, 1)}</pre>
          <p className="mt-2 text-[11px] text-faint">Typed data (eth_signTypedData_v4) · digest {toHex(typedDataDigest(p.typed))}</p>
          <pre className="num mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all text-[11px]">{JSON.stringify(JSON.parse(p.typedJson), null, 1)}</pre>
          {k && (
            <>
              <p className="mt-2 text-[11px] text-faint">Temporary key approval (eth_signTypedData_v4) · digest {toHex(typedDataDigest(k.typed))}</p>
              <pre className="num mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all text-[11px]">{JSON.stringify(JSON.parse(k.json), null, 1)}</pre>
            </>
          )}
        </details>
      </div>
    </section>
  );
}

function Result({ out, after, coin }: { out: SendOutcome | null; after: HlPosition | null | "unchanged" | "reading"; coin: string }) {
  const k = out?.k ?? "sending";
  const level = k === "filled" || k === "accepted" ? "safe" : k === "refused" ? "danger" : k === "sending" ? "unknown" : "watch";
  return (
    <LevelBox role="status" aria-live="polite" level={level} data-post-sign={k} className="mt-4 flex items-start gap-2.5 rounded-xl p-3.5 text-[13px]">
      <span className="lvl-text mt-0.5 shrink-0">{k === "sending" || after === "reading" ? <Spinner size={16} /> : level === "safe" ? <CheckCircle size={16} /> : level === "danger" ? <XOctagon size={16} /> : <Alert size={16} />}</span>
      <div className="flex min-w-0 flex-col gap-1.5">
        {k === "sending" && <p>Signature checked. Sending to Hyperliquid… Do not sign again.</p>}
        {out?.k === "filled" && (
          <p>
            <span className="font-semibold">Done.</span> Filled <span className="num">{tokens(out.size)}</span> at <span className="num">{fmtPrice(out.avgPx)}</span> average.
          </p>
        )}
        {out?.k === "accepted" && <p className="font-semibold">Done. Hyperliquid accepted it.</p>}
        {out?.k === "not-filled" && <p>Nothing filled inside the price bound, so nothing changed. Widen the bound or try again.</p>}
        {out?.k === "refused" && <p className="text-danger">Hyperliquid refused it: {out.reason}. Nothing changed.</p>}
        {out?.k === "unknown" && (
          <p>
            No clear answer ({out.reason}). It may have gone through. Check the position before trying again.
          </p>
        )}
        {after === "reading" && out && <p className="text-muted">Reading the position…</p>}
        {after !== "reading" && after !== "unchanged" && after !== null && (
          <p className="num text-muted">
            Now {tokens(Math.abs(after.szi))} · liq. price {after.liquidationPx === null ? "none" : fmtPrice(after.liquidationPx)} · margin {fmtUsd(after.marginUsed)}
          </p>
        )}
        {after === null && out && (out.k === "filled" || out.k === "accepted") && <p className="text-muted">Position closed.</p>}
        {(out?.k === "unknown" || after === "unchanged") && (
          <ButtonLink size="sm" className="self-start" href={tradeUrl(coin)} target="_blank" rel="noreferrer">
            <External size={13} /> Check on Hyperliquid
          </ButtonLink>
        )}
      </div>
    </LevelBox>
  );
}

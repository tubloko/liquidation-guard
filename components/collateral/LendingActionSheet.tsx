"use client";
// Repay part of a debt or add collateral on a lending position, from the wallet (Kamino, marginfi: the protocol comes in
// as an adapter, lib/lending/action.ts). Fresh read -> target-buffer advice for both options -> amount -> build + guard +
// simulate -> review -> sign in the connected wallet -> confirmed. Loaded only when opened (next/dynamic in the cockpit,
// through the protocol's wrapper). The sign button exists only when the connected wallet owns the position AND the
// guard and simulation passed.
import { useEffect, useMemo, useRef, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { trackAction } from "@/lib/metrics/client";
import type { ActionVenue } from "@/lib/metrics/shared";
import { fmtPct, fmtPrice, fmtUsd, shortAddr } from "@/lib/format";
import { formatUnits, parseAmount } from "@/lib/tx/flow";
import { WSOL_MINT } from "@kroklabs/core/tx/constants";
import { depositForBuffer, metrics, repayForBuffer, toBaseUnitsCeil, type KMetrics, type ToTarget, type WeightedLeg } from "@kroklabs/core/kamino/math";
import {
  isActionTerminal, type ActionBalances, type ActionFresh, type ActionKind, type ActionPending, type ActionPrepared, type ActionStatus, type LendingActionAdapter,
} from "@/lib/lending/action";
import type { LendingRow } from "@/lib/lending/rows";
import { positionPair } from "@/lib/lending/labels";
import type { WalletTag } from "@/lib/watchlist/types";
import ConnectButton from "../wallet/ConnectButton";
import { SwitchPrompt } from "../wallet/WalletPrompts";
import { riskLevel } from "@/components/ui/risk";
import { riskState } from "@kroklabs/core/risk-core/types";
import { Alert, ArrowRight, Check, CheckCircle, External, Eye, Lock, Shield, Spinner, XOctagon } from "@/components/ui/icons";
import { Button } from "@/components/ui/Button";
import { Sheet } from "@/components/ui/Sheet";
import { ChipButton, Field, LevelBox, Segmented, Select, Tile } from "@/components/ui/primitives";
import LiqCostLine from "@/components/ui/LiqCostLine";

const MAX_AGE_MS = 45_000;
const TARGETS = [0.1, 0.2, 0.3];
const explorer = (kind: "tx" | "account", v: string) => `https://solscan.io/${kind}/${v}`;

export interface SheetProps {
  row: LendingRow;
  onClose: () => void;
  onDone: () => void;
  ownerTag?: WalletTag;
  onSwitchWallet?: () => void;
  /** Starting action, leg and amount (a de-risk line's option); the user still reviews and signs. */
  initial?: { kind: ActionKind; reserve: string; text: string };
}

type Phase =
  | { k: "edit" }
  | { k: "preparing" }
  | { k: "ready"; p: ActionPrepared }
  | { k: "error"; msg: string }
  | { k: "signing"; p: ActionPrepared }
  | { k: "tracking"; rec: ActionPending; st: ActionStatus | null; p?: ActionPrepared };

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const tokens = (n: number) => (n >= 1000 ? n.toLocaleString("en-US", { maximumFractionDigits: 2 }) : n.toLocaleString("en-US", { maximumSignificantDigits: 5 }));

export default function LendingActionSheet({ row, onClose, onDone, ownerTag, onSwitchWallet, initial, adapter: ad }: SheetProps & { adapter: LendingActionAdapter<any, any, any> }) {
  const { publicKey, connected, signTransaction, wallet } = useWallet();
  const position = ad.position;
  const owner = row.owner;
  const isOwner = connected && publicKey?.toBase58() === owner;
  const mustSwitch = !isOwner && ownerTag?.access === "mine";

  // Anonymous usage counts (lib/metrics): one step name per protocol, no position or wallet data.
  const venue = ad.protocol.toLowerCase() as ActionVenue;
  useEffect(() => trackAction(`${venue}.preview`), [venue]);

  const [fresh, setFresh] = useState<ActionFresh | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [kind, setKind] = useState<ActionKind>(initial?.kind ?? "repay");
  const [reserve, setReserve] = useState<string | null>(initial?.reserve ?? null);
  const [target, setTarget] = useState(0.2);
  const [text, setText] = useState(initial?.text ?? "");
  const [all, setAll] = useState(false);
  const [bal, setBal] = useState<ActionBalances | null>(null);
  const [phase, setPhase] = useState<Phase>({ k: "edit" });
  const [now, setNow] = useState(Date.now());
  const ctrl = useRef<AbortController | null>(null);

  const load = () => {
    setLoadErr(null);
    ad.read()
      .then((f) => {
        setFresh(f);
        const big = (ls: WeightedLeg[]) => [...ls].sort((a, b) => b.amount * b.price - a.amount * a.price)[0]?.reserve ?? null;
        setReserve((r) => r ?? big(f.state.debt));
        const b = metrics(f.state).buffer;
        if (b !== null && b >= 0.2) setTarget(b >= 0.3 ? Math.min(0.5, Math.ceil((b + 0.05) * 10) / 10) : 0.3);
      })
      .catch((e) => setLoadErr(e instanceof Error ? e.message : String(e)));
  };
  useEffect(() => {
    load();
    const rec = ad.loadPending();
    if (rec) watch(rec);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
      ctrl.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [position]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && phase.k !== "signing" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, phase.k]);
  useEffect(() => {
    if (phase.k !== "ready") return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [phase.k]);

  const legs = fresh ? (kind === "repay" ? fresh.state.debt : fresh.state.collateral) : [];
  const leg = legs.find((l) => l.reserve === reserve) ?? null;
  const refs = useMemo(() => (fresh && reserve ? ad.tokenOf(fresh, reserve) : null), [ad, fresh, reserve]);
  const why = fresh && leg ? ad.unsupported?.(fresh, kind, leg.reserve) ?? null : null;
  useEffect(() => {
    setBal(null);
    if (!refs) return;
    let live = true;
    ad.readBalances(owner, refs.mint, refs.tokenProgram).then((b) => live && setBal(b)).catch(() => {});
    return () => {
      live = false;
    };
  }, [ad, owner, refs]);

  const before = useMemo(() => (fresh ? metrics(fresh.state) : null), [fresh]);
  // Advice: what each option needs for the target buffer, on its own (largest leg of the other side by default; only
  // legs this app can act on).
  const advice = useMemo(() => {
    if (!fresh) return null;
    const ok = (k: ActionKind) => (l: WeightedLeg) => !ad.unsupported?.(fresh, k, l.reserve);
    const pick = (ls: WeightedLeg[], k: ActionKind) => (kind === k && leg && ok(k)(leg) ? leg : [...ls].filter(ok(k)).sort((a, b) => b.amount * b.price - a.amount * a.price)[0]);
    const r = pick(fresh.state.debt, "repay"), d = pick(fresh.state.collateral, "deposit");
    const opt = (k: ActionKind, l: WeightedLeg | undefined) => {
      if (!l) return null;
      const need: ToTarget = k === "repay" ? repayForBuffer(fresh.state, l.reserve, target) : depositForBuffer(fresh.state, l.reserve, target);
      if (!(need.tokens > 0) || !Number.isFinite(need.tokens)) return { k, leg: l, need, after: null as KMetrics | null };
      const units = k === "repay" && need.tokens >= l.amount ? ("all" as const) : toBaseUnitsCeil(need.tokens, l.decimals);
      return { k, leg: l, need, after: ad.predict(fresh, k, l.reserve, units) };
    };
    return [opt("repay", r), opt("deposit", d)].filter(Boolean) as NonNullable<ReturnType<typeof opt>>[];
  }, [ad, fresh, target, kind, leg]);

  const amount: bigint | "all" | null = all ? "all" : leg ? parseAmount(text, leg.decimals) : null;
  const preview = useMemo(() => {
    if (!fresh || !leg || amount === null || (amount !== "all" && amount <= 0n)) return null;
    try {
      return ad.predict(fresh, kind, leg.reserve, amount);
    } catch {
      return null;
    }
  }, [ad, fresh, leg, amount, kind]);

  const watch = (rec: ActionPending, base64?: string, p?: ActionPrepared) => {
    ctrl.current?.abort();
    const c = new AbortController();
    ctrl.current = c;
    setPhase({ k: "tracking", rec, st: null, p });
    void ad.watch({
      rec, base64, signal: c.signal,
      onState: (st) => {
        if (c.signal.aborted) return;
        setPhase({ k: "tracking", rec, st, p });
        if (st.k === "confirmed") onDone();
      },
    }).catch(() => {});
  };

  const prepare = async () => {
    if (!leg || amount === null || why) return;
    const pending = ad.loadPending();
    if (pending) return watch(pending);
    ctrl.current?.abort();
    ctrl.current = new AbortController();
    setPhase({ k: "preparing" });
    try {
      const { fresh: f, prepared } = await ad.prepare({ kind, key: leg.reserve, amount, signal: ctrl.current.signal });
      setFresh(f);
      setNow(Date.now());
      setPhase({ k: "ready", p: prepared });
      trackAction(`${venue}.simulate`);
    } catch (e) {
      if (!ctrl.current.signal.aborted) setPhase({ k: "error", msg: e instanceof Error ? e.message : String(e) });
    }
  };

  const sign = async (p: ActionPrepared) => {
    if (!isOwner || !p.sim.ok || Date.now() - p.preparedAt > MAX_AGE_MS) return;
    const pending = ad.loadPending();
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
      v = ad.verifySigned(signed, p);
    } catch (e) {
      setPhase({ k: "error", msg: e instanceof Error ? e.message : String(e) });
      return;
    }
    const rec = ad.pendingFor(p, v.signature, actionLabel(p, leg));
    if (!ad.savePending(rec)) {
      setPhase({ k: "error", msg: "This browser blocks local storage, so the app cannot remember the transaction across a reload and cannot guarantee it will not send a second one. Nothing was sent." });
      return;
    }
    trackAction(`${venue}.sign`);
    watch(rec, v.base64, p);
  };

  const reviewRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (phase.k === "ready" || phase.k === "error") reviewRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [phase.k]);

  const unresolved = phase.k === "tracking" && (phase.st === null || !isActionTerminal(phase.st));
  const busy = phase.k === "preparing" || phase.k === "signing" || unresolved;
  const stale = phase.k === "ready" && now - phase.p.preparedAt > MAX_AGE_MS;
  const edit = () => (phase.k === "ready" || phase.k === "error" || (phase.k === "tracking" && !unresolved)) && setPhase({ k: "edit" });
  const choose = (k: ActionKind, r: string, units?: bigint | "all") => {
    setKind(k);
    setReserve(r);
    const l = (k === "repay" ? fresh?.state.debt : fresh?.state.collateral)?.find((x) => x.reserve === r);
    if (units === "all") (setAll(true), setText(""));
    else if (units !== undefined && l) (setAll(false), setText(formatUnits(units, l.decimals)));
    else (setAll(false), setText(""));
    edit();
  };
  const debtUnits = fresh && leg && kind === "repay" ? ad.debtUnits(fresh, leg.reserve) : 0n;
  const maxUnits = bal && leg ? (kind === "repay" ? (bal.spendable >= debtUnits + (debtUnits * ad.repayAllMarginBps) / 10_000n + 1n ? "all" : bal.spendable < debtUnits ? bal.spendable : null) : bal.spendable) : null;

  return (
    <Sheet
      labelledBy="ka-title"
      onClose={onClose}
      locked={phase.k === "signing"}
      data-testid={ad.testId}
      heading={
        <>
          <h2 id="ka-title" className="text-[20px] font-semibold tracking-tight">
            {ad.protocol} · {positionPair(row)}
          </h2>
          <p className="text-[13px] text-muted">{row.market}</p>
        </>
      }
    >
      <div className="flex-1 overflow-y-auto px-4 pb-4 pt-3 sm:px-5 sm:pb-5">
        <p className="flex items-start gap-2 rounded-lg bg-surface-2 p-2.5 text-[13px] leading-relaxed">
          <Alert size={14} className="mt-0.5 shrink-0 text-watch" />
          <span>
            <b>Not yet proven on mainnet</b>: passes simulation on {ad.protocol} {ad.noun}s; no transaction from this app has landed yet.
          </span>
        </p>
        <LiqCostLine cost={row.liqCost} className="mt-3" />

        {!fresh && !loadErr && (
          <p className="mt-4 flex items-center gap-2 text-[13px] text-muted" role="status">
            <Spinner size={13} /> Reading the {ad.noun}
          </p>
        )}
        {loadErr && (
          <p role="alert" className="mt-4 flex flex-wrap items-center gap-2 text-[13px] text-danger">
            <XOctagon size={15} /> {loadErr}
            <Button size="sm" onClick={load}>
              Retry
            </Button>
          </p>
        )}

        {fresh && before && advice && (
          <>
            <Tile aria-label="Back to a safe buffer" as="section" className="mt-4 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[13px] text-muted">
                  Buffer now <b className="num text-ink">{fmtPct(before.buffer)}</b>
                  {before.liqPrice !== null && (
                    <>
                      {" "}· liq. if SOL {before.direction === "up" ? "rises" : "falls"} to <b className="num text-ink">{fmtPrice(before.liqPrice)}</b>
                    </>
                  )}
                </span>
                <Segmented mode="pressed" label="Target buffer" value={target} options={TARGETS.map((t) => ({ value: t, label: fmtPct(t, 0) }))} onChange={setTarget} />
              </div>
              <ul className="mt-3 flex flex-col gap-2">
                {advice.map((a) => (
                  <li key={a.k} className="flex flex-wrap items-center justify-between gap-2 text-[13px]" data-option={a.k}>
                    {a.need.tokens > 0 && Number.isFinite(a.need.tokens) ? (
                      <span>
                        {a.k === "repay" ? "Repay" : "Add"} <b className="num">{tokens(a.need.tokens)} {a.leg.symbol}</b> <span className="num text-muted">({fmtUsd(a.need.usd)})</span>
                        {a.after && (
                          <span className="num text-muted">
                            {" "}→ buffer {a.after.weightedDebt === 0 ? "debt cleared" : fmtPct(a.after.buffer)}
                            {a.after.liqPrice !== null ? ` · liq. SOL ${fmtPrice(a.after.liqPrice)}` : ""}
                          </span>
                        )}
                        {a.need.short && <span className="text-watch"> · all of this debt; still short of {fmtPct(target, 0)}</span>}
                      </span>
                    ) : (
                      <span className="text-muted">{a.k === "repay" ? "Repay" : "Add"}: already above {fmtPct(target, 0)}</span>
                    )}
                    {a.need.tokens > 0 && Number.isFinite(a.need.tokens) && (
                      <Button size="sm" disabled={busy} onClick={() => choose(a.k, a.leg.reserve, a.k === "repay" && a.need.tokens >= a.leg.amount ? "all" : toBaseUnitsCeil(a.need.tokens, a.leg.decimals))}>
                        Use
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            </Tile>

            <div className="mt-4 flex flex-wrap items-center gap-2">
              <Segmented
                mode="tabs"
                label="Action"
                value={kind}
                options={(["repay", "deposit"] as const).map((k) => ({ value: k, label: k === "repay" ? "Repay" : "Add collateral" }))}
                disabled={busy}
                onChange={(k) => {
                  const ls = k === "repay" ? fresh.state.debt : fresh.state.collateral;
                  choose(k, (ls.find((l) => !ad.unsupported?.(fresh, k, l.reserve)) ?? ls[0])?.reserve ?? "");
                }}
              />
              {legs.length > 1 && (
                <Select className="!w-auto py-1 text-[13px]" aria-label="Token" value={reserve ?? ""} disabled={busy} onChange={(e) => choose(kind, e.target.value)}>
                  {legs.map((l) => (
                    <option key={l.reserve} value={l.reserve}>
                      {l.symbol}
                    </option>
                  ))}
                </Select>
              )}
            </div>

            {leg && why && (
              <p className="mt-3 flex items-start gap-2 text-[13px]" role="note">
                <Alert size={14} className="mt-0.5 shrink-0 text-watch" /> {why}
              </p>
            )}
            {leg && !why && (
              <div className="mt-3 flex flex-col gap-1.5">
                <label htmlFor="ka-amount" className="flex flex-wrap items-baseline justify-between gap-2 text-[13px] font-medium">
                  <span>Amount ({leg.symbol})</span>
                  <span className="num text-[11px] font-normal text-muted">
                    {kind === "repay" ? `debt ${tokens(leg.amount)} · ` : ""}wallet {bal ? tokens(Number(bal.spendable) / 10 ** leg.decimals) : "…"}
                    {leg.mint === WSOL_MINT ? " (after fees)" : ""}
                  </span>
                </label>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <div className="relative min-w-0 flex-1">
                    <Field
                      id="ka-amount"
                      inputMode="decimal"
                      autoComplete="off"
                      className="num pr-28 text-[20px]"
                      placeholder={all ? "all of it" : "0"}
                      value={all ? "" : text}
                      onChange={(e) => {
                        setAll(false);
                        setText(e.target.value);
                        edit();
                      }}
                      aria-invalid={!all && text !== "" && amount === null}
                      disabled={busy}
                    />
                    <span className="num pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[13px] text-muted">
                      {all ? "all" : amount !== null && amount !== "all" ? `≈ ${fmtUsd((Number(amount) / 10 ** leg.decimals) * leg.price)}` : leg.symbol}
                    </span>
                  </div>
                  <Button variant="primary" size="lg" className="shrink-0" onClick={prepare} disabled={amount === null || (amount !== "all" && amount <= 0n) || busy}>
                    {phase.k === "preparing" ? (
                      <>
                        <Spinner size={15} /> Checking…
                      </>
                    ) : (
                      "Check & simulate"
                    )}
                  </Button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {maxUnits !== null && (
                    <ChipButton disabled={busy} onClick={() => choose(kind, leg.reserve, maxUnits === "all" ? "all" : maxUnits)}>
                      {maxUnits === "all" ? "Repay all" : kind === "repay" ? "Max (wallet)" : "Max"}
                    </ChipButton>
                  )}
                </div>
                {!all && text !== "" && amount === null && <p className="text-[13px] text-danger">Enter a number with at most {leg.decimals} decimals.</p>}
              </div>
            )}

            <Tile aria-label="Preview" as="section" className="mt-4 grid grid-cols-[1fr_auto_1fr] items-center gap-3 p-3.5">
              <Side title="Now" m={before} />
              <ArrowRight size={18} className={preview ? "text-accent" : "text-faint"} />
              <Side title="After (≈)" m={preview} strong />
            </Tile>
          </>
        )}

        {phase.k === "preparing" && (
          <ul className="mt-4 flex flex-col gap-1.5 text-[13px] text-muted" role="status">
            {[`Reading the ${ad.noun}`, "Building", "Checking every instruction", "Simulating on mainnet"].map((t) => (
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
        {(phase.k === "ready" || phase.k === "signing" || (phase.k === "tracking" && phase.p)) && <Review p={phase.p!} leg={leg} ad={ad} />}
        {phase.k === "tracking" && (
          <Status rec={phase.rec} st={phase.st} onForget={() => {
            if (!window.confirm("Forget this transaction? Only after checking on Solscan that it did not land.")) return;
            ctrl.current?.abort();
            ad.clearPending();
            setPhase({ k: "edit" });
          }} />
        )}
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
            <Button variant="primary" size="lg" className="w-full" onClick={() => sign(phase.p)}>
              <Lock size={16} /> Sign in wallet
            </Button>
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
                {connected ? `The connected wallet does not own this ${ad.noun}.` : "Preview only. Connect the owner wallet to sign:"}
              </span>
              {!connected && <ConnectButton navigate={false} label="Connect this wallet to act" shortLabel="Connect to act" />}
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}

function actionLabel(p: ActionPrepared, leg: WeightedLeg | null): string {
  const sym = leg?.symbol ?? "";
  if (p.isAll) return `Repay all ${sym}`;
  return `${p.kind === "repay" ? "Repay" : "Add"} ${leg ? formatUnits(p.amount, leg.decimals) : p.amount.toString()} ${sym}`;
}

/** Buffer and SOL liquidation price, before or after. */
function Side({ title, m, strong = false }: { title: string; m: KMetrics | null; strong?: boolean }) {
  const cleared = m !== null && m.weightedDebt === 0;
  const level = !m || m.buffer === null ? (cleared ? "safe" : "unknown") : riskLevel(riskState(m.distance ?? m.buffer), m.distance ?? m.buffer);
  return (
    <div className="min-w-0" data-level={level}>
      <div className="text-[11px] uppercase tracking-wider text-faint">{title}</div>
      <div className={`num truncate text-[20px] tracking-tight ${strong ? "lvl-text font-semibold" : "text-muted"}`}>{cleared ? "no debt" : m ? fmtPct(m.buffer) : "—"}</div>
      <div className="num truncate text-[13px] text-muted">{m && m.liqPrice !== null ? `liq. SOL ${fmtPrice(m.liqPrice)}` : cleared ? "" : m ? "no SOL trigger" : "buffer"}</div>
    </div>
  );
}

function Review({ p, leg, ad }: { p: ActionPrepared; leg: WeightedLeg | null; ad: LendingActionAdapter<any, any, any> }) {
  const g = p.guard;
  const all = p.isAll;
  const amount = all ? `all of the ${leg?.symbol ?? ""} debt` : `${leg ? formatUnits(p.amount, leg.decimals) : p.amount} ${leg?.symbol ?? ""}`;
  const sim = p.sim;
  const lamports = (v: bigint) => `${formatUnits(v, 9)} SOL`;
  return (
    <section aria-label="What you sign" className="mt-4 overflow-hidden rounded-xl bg-surface-2">
      <div className="p-3.5 text-[13px]">
        <h3 className="flex items-center gap-2 font-semibold">
          <Shield size={15} className="text-accent" /> What you sign
        </h3>
        <p className="mt-1.5 text-[15px] leading-relaxed">
          {p.kind === "repay" ? "You repay" : "You deposit"} <b className="num">{amount}</b> {p.kind === "repay" ? "on" : "into"} your {ad.protocol} {ad.noun} from your wallet. Nothing else; if your wallet changes the transaction while signing, nothing is sent.
        </p>
        <ul className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-muted">
          <li className="flex items-center gap-1.5">
            <Check size={13} className="text-safe" strokeWidth={2.5} /> Fresh {ad.noun} read
          </li>
          <li className="flex items-center gap-1.5">
            <Check size={13} className="text-safe" strokeWidth={2.5} /> Instruction allow-list passed
          </li>
          <li className="flex items-center gap-1.5" data-sim={sim.ok ? "ok" : "failed"}>
            {sim.ok ? <Check size={13} className="text-safe" strokeWidth={2.5} /> : <XOctagon size={13} className="text-danger" />}
            {sim.ok ? "Simulated OK" : "Simulation failed"}
          </li>
        </ul>
        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 pt-1 text-[13px]">
          <dt className="text-muted">Buffer after</dt>
          <dd className="num">
            {sim.debtCleared ? "debt cleared" : sim.simBuffer !== null ? `${fmtPct(sim.simBuffer, 2)} (${ad.review.simLabel})` : "—"}
            <span className="text-muted"> · ours {p.predicted.weightedDebt === 0 ? "debt cleared" : fmtPct(p.predicted.buffer, 2)}</span>
          </dd>
          {p.predicted.liqPrice !== null && (
            <>
              <dt className="text-muted">Liq. SOL price</dt>
              <dd className="num">
                {fmtPrice(p.before.liqPrice)} → {fmtPrice(p.predicted.liqPrice)}
              </dd>
            </>
          )}
          <dt className="text-muted">Program</dt>
          <dd className="min-w-0">
            {ad.review.program} <span className="num block break-all text-[11px] text-faint">{ad.review.programId}</span>
          </dd>
          <dt className="text-muted">Instruction</dt>
          <dd className="min-w-0 break-words">{ad.review.instruction(p)}</dd>
          <dt className="text-muted">{cap(ad.noun)}</dt>
          <dd>
            <a className="num inline-flex items-center gap-1 underline decoration-[var(--border-strong)] underline-offset-2" href={explorer("account", ad.position)} target="_blank" rel="noreferrer">
              {shortAddr(ad.position)} <External size={11} />
            </a>
          </dd>
          <dt className="text-muted">Network fee</dt>
          <dd className="num">
            ≤ {lamports(sim.feeLamports)} · {sim.unitsConsumed?.toLocaleString() ?? "?"} CU (limit {g.cuLimit.toLocaleString()})
          </dd>
          <dt className="text-muted">{ad.protocol} fee</dt>
          <dd>{ad.review.fee(p)}</dd>
          {g.wrap && (
            <>
              <dt className="text-muted">wSOL</dt>
              <dd>
                {formatUnits(g.wrap.lamports, 9)} SOL is wrapped in your own wSOL account and the account is closed at the end{all ? " (what is not needed comes back)" : ""}; wSOL you held there comes back as SOL.
              </dd>
            </>
          )}
        </dl>
        <details className="mt-3 rounded-lg bg-surface-2 px-3 py-2">
          <summary className="cursor-pointer text-[13px] font-medium text-muted">Raw transaction</summary>
          <ol className="num mt-2 list-decimal pl-5 text-[11px]">
            {g.message.instructions.map((ix, i) => (
              <li key={i} className="break-all">
                {g.kinds[i].kind} · {ix.programId}
              </li>
            ))}
          </ol>
          <p className="num mt-2 break-all text-[11px] text-faint">base64: {p.base64}</p>
          {!sim.ok && <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap text-[11px]">{sim.logs.slice(-12).join("\n")}</pre>}
        </details>
      </div>
    </section>
  );
}

function Status({ rec, st, onForget }: { rec: ActionPending; st: ActionStatus | null; onForget: () => void }) {
  const tx = (
    <a className="num inline-flex items-center gap-1 underline decoration-[var(--border-strong)] underline-offset-2" href={explorer("tx", rec.signature)} target="_blank" rel="noreferrer">
      {shortAddr(rec.signature)} <External size={11} />
    </a>
  );
  const k = st?.k ?? "checking";
  const level = k === "confirmed" ? "safe" : k === "failed" ? "danger" : k === "expired" ? "watch" : "unknown";
  const working = !st || !isActionTerminal(st);
  return (
    <LevelBox role="status" aria-live="polite" level={level} data-post-sign={k} className="mt-4 flex items-start gap-2.5 rounded-xl p-3.5 text-[13px]">
      <span className="lvl-text mt-0.5 shrink-0">{working ? <Spinner size={16} /> : k === "confirmed" ? <CheckCircle size={16} /> : k === "failed" ? <XOctagon size={16} /> : <Alert size={16} />}</span>
      <div className="flex min-w-0 flex-col gap-1.5">
        {k === "checking" && <p>Checking the chain for your earlier transaction {tx} ({rec.label})… A new one is blocked until its outcome is known.</p>}
        {k === "sending" && <p>Signed bytes verified. Broadcasting {tx}… Do not sign again.</p>}
        {k === "submitted" && <p>Sent {tx}. Not yet confirmed; checking. Do not sign again.</p>}
        {st?.k === "refused-checking" && <p>The RPC node refused it ({st.error}), so it was most likely not broadcast. Checking until it expires (about a minute). Do not sign again yet.</p>}
        {st?.k === "unknown" && <p>Status unknown: {st.reason}. Still checking; do not sign again. Look it up: {tx}.</p>}
        {st?.k === "expired" && <p>Not landed: the transaction expired{st.refused ? ` (refused: ${st.refused})` : ""}. Nothing moved. You can try again.</p>}
        {st?.k === "failed" && <p className="text-danger">Landed with an error ({st.error}): nothing moved but the network fee. Tx {tx}.</p>}
        {k === "confirmed" && (
          <p data-state="safe">
            <span className="state-text font-semibold">Done, confirmed on chain.</span> {rec.label}. Tx {tx}.
          </p>
        )}
        {working && Date.now() - rec.createdAt > 10 * 60_000 && (
          <Button variant="ghost" className="self-start text-[13px]" onClick={onForget}>
            I checked on Solscan: forget this transaction
          </Button>
        )}
      </div>
    </LevelBox>
  );
}

"use client";
// The one number: smallest distance to liquidation, whose it is, where it dies; a depth strip with every position as
// a dot; shortcuts to add collateral (Hyperliquid: add margin) and to the what-if card. Perps positions count by how far their mark must move;
// borrow positions (Kamino, marginfi, Jupiter Lend) by how far SOL must move to their protocol's threshold. Borrow
// positions SOL does not trigger (hedged, no SOL leg, a JLP leg) have no such distance: the Borrow positions card
// shows their health buffer instead.
import Card from "@/components/card/Card";
import { frame, type CardSlot } from "@/components/card/meta";
import { useBoard } from "@/components/board/context";
import { DistanceBar, gaugeFill, RiskBadge, riskLevel } from "@/components/ui/risk";
import Odometer from "@/components/ui/Odometer";
import { Eye, Plus, Sliders } from "@/components/ui/icons";
import { walletName } from "@/components/watchlist/WalletChip";
import { fmtPct, fmtPrice } from "@/lib/format";
import { lendingLabel, lendingRisk } from "@/lib/lending/rows";
import { Button } from "@/components/ui/Button";
import LiqCostLine from "@/components/ui/LiqCostLine";
import AskChip from "@/components/ask/AskChip";
import { positionPair } from "@/lib/lending/labels";

const VENUE = { jupiter: "Jupiter", phoenix: "Phoenix", gmtrade: "GMTrade", hyperliquid: "Hyperliquid" } as const;
const MAX_DOTS = 60;

/** What the add-collateral shortcut can do for this wallet right now (the sheet itself decides who can sign). */
export function addLabel(access: "active" | "mine" | "watch" | undefined, connected: boolean, venue?: string): { text: string; preview: boolean } {
  // Two labels everywhere (copy review 2026-12-08): the owner adds, anyone else previews. `connected` is kept for callers.
  // Hyperliquid calls it margin.
  void connected;
  return access === "active" || access === "mine" ? { text: venue === "hyperliquid" ? "Add margin" : "Add collateral", preview: false } : { text: "Preview", preview: true };
}

/** The Kamino / marginfi shortcut: the owner repays or adds; anyone else previews. */
export const lendLabel = (access: "active" | "mine" | "watch" | undefined) => (access === "active" || access === "mine" ? "Repay or add" : "Preview");

export default function ClosestCard(slot: CardSlot) {
  const b = useBoard();
  const lend = b.closestLending ?? null;
  const c = lend ? null : b.totals.closest;
  const level = b.closestLevel;
  const dots = [
    ...b.rows.filter((r) => r.distance !== null && r.state !== "unknown").map((r) => ({ id: r.id, distance: r.distance!, level: riskLevel(r.state, r.distance), title: `${r.market} ${r.side} ${fmtPct(r.distance)}` })),
    ...b.lending.rows.flatMap((r) => {
      const k = lendingRisk(r);
      return k ? [{ id: r.rowId, distance: k.value, level: riskLevel(r.state, k.value), title: `${lendingLabel(r)} ${fmtPct(k.value)} (${k.kind === "sol" ? "SOL move" : "health buffer"})` }] : [];
    }),
  ]
    .sort((x, y) => x.distance - y.distance)
    .slice(0, MAX_DOTS);
  const addable = c && (c.venue === "jupiter" || c.venue === "hyperliquid") && b.canAdd(c);
  const onBoard = b.whatIf.length > 0;
  const any = b.rows.length + b.lending.rows.length;
  const unknown = b.totals.unknown + b.lending.rows.filter((r) => r.state === "unknown").length;
  const lendK = lend ? lendingRisk(lend) : null;
  const distance = lendK ? lendK.value : c?.distance ?? null;
  return (
    <Card
      {...frame("closest", slot)}
      level={(b.loadingFirst && !b.lending.rows.length) || !any ? undefined : level}
      state={b.loadingFirst && !b.lending.rows.length ? "loading" : any === 0 ? (b.incomplete ? "error" : b.lending.loading ? "loading" : "empty") : "live"}
      message={
        b.incomplete
          ? { title: "Not every wallet could be read", text: `${b.incomplete} Retrying.` }
          : { title: "No open positions", text: "Checked perps and lending." }
      }
      onRetry={b.retryAll}
      notice={b.incomplete ? <span><b className="font-semibold">The closest position may not be the one shown.</b> {b.incomplete}</span> : undefined}
    >
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2" data-level={level} data-state={lend ? lend.state : c?.state} data-kind={lend ? (lendK?.kind === "buffer" ? "lending-buffer" : "lending") : c ? "perps" : undefined}>
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="big num lvl-text" data-testid="closest-distance">
            {distance !== null ? <Odometer text={fmtPct(distance)} value={distance} /> : "—"}
          </div>
          <span className="text-[13px] text-muted">
            {lend ? (
              <>
                {lendingLabel(lend)} · {lend.market}
                {!b.only && lend.wallet ? ` · ${walletName(lend.wallet)}` : ""} ·{" "}
                {lend.trigger === "past" ? (
                  <b className="font-semibold text-ink">past the liquidation threshold now</b>
                ) : lendK?.kind === "buffer" ? (
                  <>health buffer · no SOL trigger ({lend.trigger === "jlp" ? "JLP leg" : lend.trigger === "no-sol-leg" ? "no SOL leg" : "SOL on both sides"})</>
                ) : (
                  <>
                    liquidated if SOL {lend.trigger === "sol-up" ? "rises" : "falls"} to <b className="num font-semibold text-ink">{fmtPrice(lend.liqPrice)}</b>
                  </>
                )}
              </>
            ) : c ? (
              <>
                {c.market} {c.side} · {VENUE[c.venue]}
                {!b.only && c.wallet ? ` · ${walletName(c.wallet)}` : ""} · liquidates at <b className="num font-semibold text-ink">{c.liquidationPrice === null ? "—" : fmtPrice(c.liquidationPrice)}</b>
              </>
            ) : b.marksError ? (
              "Jupiter mark prices unavailable: distances are not shown."
            ) : (
              "No position with a known distance."
            )}
            {unknown ? ` · ${unknown} unknown` : ""}
          </span>
        </div>
        {level && <RiskBadge level={level} />}
      </div>
      <LiqCostLine cost={lend ? lend.liqCost : c?.liqCost} />
      <DistanceBar distance={distance} level={level ?? "unknown"} />
      {dots.length > 1 && (
      <div>
        <span className="eyebrow">All positions</span>
        <div className="strip" aria-hidden>
          <span className="axis" />
          <div className="track">
            {dots.map((d) => (
              <span key={d.id} className="dot" data-level={d.level} style={{ ["--v" as string]: gaugeFill(d.distance) }} title={d.title} />
            ))}
          </div>
          <span className="lab left-0">0%</span>
          <span className="lab left-[12.5%]">5%</span>
          <span className="lab left-1/4">10%</span>
          <span className="lab right-0">40%+</span>
        </div>
      </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {addable && (
          <Button size="sm" onClick={() => b.addCollateral(c.id)}>
            {addLabel(c.wallet?.access, b.connected).preview ? <Eye size={13} /> : <Plus size={13} />}
            {addLabel(c.wallet?.access, b.connected, c.venue).text}
          </Button>
        )}
        {addable && b.reduce && !addLabel(c.wallet?.access, b.connected).preview && (
          <Button variant="ghost" size="sm" onClick={() => b.reduce!(c.id)}>
            Reduce
          </Button>
        )}
        {lend && b.lendingAction && b.canActLending?.(lend) && (
          <Button size="sm" onClick={() => b.lendingAction!(lend.rowId)}>
            {lendLabel(lend.wallet?.access) === "Preview" ? <Eye size={13} /> : <Plus size={13} />}
            {lendLabel(lend.wallet?.access)}
          </Button>
        )}
        {lend?.protocol === "kamino" && <AskChip owner={lend.owner} rowId={lend.rowId} question={`How far is my ${positionPair(lend)} loan from liquidation?`} />}
        {lend && (
          <Button variant="ghost" size="sm" onClick={() => b.focusCard("borrow")}>
            Borrow positions
          </Button>
        )}
        {onBoard && (
          <Button variant="ghost" size="sm" onClick={() => b.focusCard("whatif")}>
            <Sliders size={13} /> What-if
          </Button>
        )}
      </div>
    </Card>
  );
}

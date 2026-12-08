"use client";
// The one number: smallest distance to liquidation, whose it is, where it dies; a depth strip with every position as
// a dot; shortcuts to add collateral and to the what-if card.
import Card from "@/components/card/Card";
import { frame, type CardSlot } from "@/components/card/meta";
import { useBoard } from "@/components/board/context";
import { DistanceBar, gaugeFill, RiskBadge, riskLevel } from "@/components/ui/risk";
import Odometer from "@/components/ui/Odometer";
import { Eye, Plus, Sliders } from "@/components/ui/icons";
import { walletName } from "@/components/watchlist/WalletChip";
import { fmtPct, fmtPrice } from "@/lib/format";

const VENUE = { jupiter: "Jupiter", phoenix: "Phoenix" } as const;
const MAX_DOTS = 60;

/** What the add-collateral shortcut can do for this wallet right now (the sheet itself decides who can sign). */
export function addLabel(access: "active" | "mine" | "watch" | undefined, connected: boolean): { text: string; preview: boolean } {
  if (access === "active") return { text: "Add collateral", preview: false };
  if (access === "mine") return { text: "Add collateral (switch wallet)", preview: false };
  return connected ? { text: "Preview add collateral (not your wallet)", preview: true } : { text: "Preview · connect to add collateral", preview: true };
}

export default function ClosestCard(slot: CardSlot) {
  const b = useBoard();
  const c = b.totals.closest;
  const level = b.closestLevel;
  const dots = b.rows.filter((r) => r.distance !== null && r.state !== "unknown").slice(0, MAX_DOTS);
  const addable = c && c.venue === "jupiter" && b.canAdd(c);
  const onBoard = b.whatIf.length > 0;
  return (
    <Card
      {...frame("closest", slot)}
      level={b.loadingFirst || !b.rows.length ? undefined : level}
      state={b.loadingFirst ? "loading" : b.rows.length === 0 ? (b.incomplete ? "error" : "empty") : "live"}
      message={
        b.incomplete
          ? { title: "Not every wallet could be read", text: `${b.incomplete} Nothing was guessed; it retries on its own.` }
          : { title: "No open positions", text: `No open Jupiter Perps or Phoenix positions${b.only ? " for this wallet" : " in the watched wallets"}.` }
      }
      onRetry={b.retryAll}
      notice={b.incomplete ? <span><b className="font-semibold">The closest position may not be the one shown.</b> {b.incomplete}</span> : undefined}
    >
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2" data-level={level} data-state={c?.state}>
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="big num lvl-text" data-testid="closest-distance">
            {c ? <Odometer text={fmtPct(c.distance)} value={c.distance} /> : "—"}
          </div>
          <span className="text-[13px] text-muted">
            {c ? (
              <>
                {c.market} {c.side} · {VENUE[c.venue]}
                {!b.only && c.wallet ? ` · ${walletName(c.wallet)}` : ""} · liquidates at <b className="num font-semibold text-ink">{c.liquidationPrice === null ? "—" : fmtPrice(c.liquidationPrice)}</b>
              </>
            ) : b.marksError ? (
              "Jupiter mark prices unavailable: distances are not shown."
            ) : (
              "No position with a known distance."
            )}
            {b.totals.unknown ? ` · ${b.totals.unknown} unknown` : ""}
          </span>
        </div>
        {level && <RiskBadge level={level} />}
      </div>
      <DistanceBar distance={c?.distance ?? null} level={level ?? "unknown"} />
      <div>
        <span className="eyebrow">All positions by distance to liquidation</span>
        <div className="strip" aria-hidden>
          <span className="axis" />
          <div className="track">
            {dots.map((r) => (
              <span key={r.id} className="dot" data-level={riskLevel(r.state, r.distance)} style={{ ["--v" as string]: gaugeFill(r.distance) }} title={`${r.market} ${r.side} ${fmtPct(r.distance)}`} />
            ))}
          </div>
          <span className="lab" style={{ left: 0 }}>0%</span>
          <span className="lab" style={{ left: "12.5%" }}>5%</span>
          <span className="lab" style={{ left: "25%" }}>10%</span>
          <span className="lab" style={{ right: 0 }}>40%+</span>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {addable && (
          <button className="btn btn-sm" onClick={() => b.addCollateral(c.id)}>
            {addLabel(c.wallet?.access, b.connected).preview ? <Eye size={13} /> : <Plus size={13} />}
            {addLabel(c.wallet?.access, b.connected).text}
          </button>
        )}
        {onBoard && (
          <button className="btn btn-sm btn-ghost" onClick={() => b.focusCard("whatif")}>
            <Sliders size={13} /> What if it moves?
          </button>
        )}
      </div>
    </Card>
  );
}

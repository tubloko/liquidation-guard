"use client";
// Unified positions: ONE table that responds to the width of the card it sits in (container query, .pos in
// app/globals.css): columns from 640 px of card width, stacked rows with a 3-column label grid below. Rows expose
// data-state (safe|risk|liquidated|unknown) and data-level (safe|watch|danger|liquidated|unknown); risk is always
// colour + icon + text.
//
// Multi-wallet seam: a row may carry `wallet` (chip + access). Actions follow the wallet's access:
//   active   -> "Add collateral" (can sign now)
//   mine     -> "Add collateral" (the sheet asks to switch the extension to that account, then continues)
//   watch    -> "Preview add" (simulation only; signing needs the owner to connect)
import type { UnifiedPosition } from "@/lib/risk-core/types";
import type { SideSum } from "@/lib/data/queries";
import type { WalletAccess, WalletTag } from "@/lib/watchlist/types";
import { fmtAge, fmtPct, fmtPrice, fmtUsd } from "@/lib/format";
import { mapFreshness } from "@/lib/data/freshness";
import { DistanceBar, RiskBadge, riskLevel, SidePill } from "@/components/ui/risk";
import { Bell, Eye, Flame, Plus } from "@/components/ui/icons";
import { WalletChip } from "@/components/watchlist/WalletChip";

export type Row = UnifiedPosition & { ahead: SideSum | null; aheadAt?: string; wallet?: WalletTag };

/** "snapshot 2.1 h old" under the map-derived numbers once the snapshot is stale. */
function SnapshotAge({ at }: { at?: string }) {
  const f = mapFreshness(at, Date.now());
  if (f.level !== "stale" || f.ageMs === null) return null;
  return (
    <div className="lvl-text whitespace-nowrap text-[11px]" data-level="watch" title="Market map snapshot age: the collector runs on a GitHub schedule, which can run late.">
      snapshot {fmtAge(f.ageMs)} old
    </div>
  );
}

const VENUE = { jupiter: "Jupiter", phoenix: "Phoenix" } as const;
const BURN_LABEL = { measured: "measured", instant: "≈ current rate", "last-hour": "last hour", none: "" } as const;

/** Jupiter rows with exact chain data and a supported collateral token can get the add-collateral action. */
export type CanAdd = (r: Row) => boolean;

interface Props {
  rows: Row[];
  onAddCollateral?: (id: string) => void;
  canAdd?: CanAdd;
  /** Access of the wallet these rows belong to when rows carry no `wallet` (single-wallet page). Default "watch". */
  access?: WalletAccess;
  /** Jump to / open the alert control for this position's wallet. Hidden when absent. */
  onAlert?: (id: string) => void;
  /** Show the wallet chip on each row (combined multi-wallet list). */
  showWallet?: boolean;
}

const pnlClass = (v: number | null) => (v === null || v === 0 ? "" : v > 0 ? "text-long" : "text-short");

function Actions({ r, onAdd, canAdd, access, onAlert, full = false }: { r: Row; onAdd?: (id: string) => void; canAdd?: CanAdd; access: WalletAccess; onAlert?: (id: string) => void; full?: boolean }) {
  const jup = r.venue === "jupiter" && !!onAdd;
  const ok = jup && (canAdd ? canAdd(r) : true);
  const a = r.wallet?.access ?? access;
  if (!jup && !onAlert) return null;
  return (
    <div className={`flex items-center gap-1.5 ${full ? "w-full" : "justify-end"}`}>
      {jup &&
        (a === "watch" ? (
          <button
            className={`btn btn-sm ${full ? "flex-1" : ""}`}
            onClick={() => onAdd!(r.id)}
            disabled={!ok}
            title={ok ? "View only: preview the new liquidation price and simulate. Signing needs the owner wallet." : "Needs on-chain data and SOL/USDC/USDT collateral"}
          >
            <Eye size={13} /> Preview add
          </button>
        ) : (
          <button
            className={`btn btn-sm btn-primary ${full ? "flex-1" : ""}`}
            onClick={() => onAdd!(r.id)}
            disabled={!ok}
            title={ok ? (a === "mine" ? "Add collateral: you will be asked to switch to this wallet to sign" : "Add collateral to this position") : "Needs on-chain data and SOL/USDC/USDT collateral"}
          >
            <Plus size={13} /> Add collateral
          </button>
        ))}
      {onAlert && (
        <button className="btn btn-sm btn-icon !w-[30px]" onClick={() => onAlert(r.id)} aria-label={`Set an alert for ${r.market} ${r.side}`} title="Set an alert">
          <Bell size={14} />
        </button>
      )}
    </div>
  );
}

export default function PositionsTable({ rows, onAddCollateral, canAdd, access = "watch", onAlert, showWallet = false }: Props) {
  return (
    <section aria-label="Positions" className="pos-wrap">
      <table className="pos">
        <thead>
          <tr>
            <th>Position</th>
            <th>Size · Coll.</th>
            <th>Entry · Mark</th>
            <th>PnL</th>
            <th>Liq. price</th>
            <th className="!text-left">Distance to liq.</th>
            <th>Burn / h</th>
            <th title="Same-side Jupiter positions that liquidate before this one (market snapshot)">Liq. first</th>
            <th>
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const level = riskLevel(r.state, r.distance);
            return (
              <tr key={r.id} data-state={r.state} data-level={level} title={r.notes.join("\n")}>
                <td>
                  <div className="flex items-center gap-2">
                    <span className="text-[15px] font-semibold tracking-tight">{r.market}</span>
                    <SidePill side={r.side} />
                    <span className="pos-badge ml-auto">
                      <RiskBadge level={level} />
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 whitespace-nowrap text-xs text-muted">
                    {VENUE[r.venue]} · {r.account}
                    {showWallet && r.wallet && <WalletChip wallet={r.wallet} />}
                  </div>
                </td>
                <td className="num" data-l="Size · Coll.">
                  {fmtUsd(r.sizeUsd, { compact: true })}
                  <span className="sub">{r.collateralUsd === null ? "account margin" : fmtUsd(r.collateralUsd, { compact: true })}</span>
                </td>
                <td className="num" data-l="Entry · Mark">
                  {fmtPrice(r.entryPrice)}
                  <span className="sub">{fmtPrice(r.markPrice)}</span>
                </td>
                <td className={`num ${pnlClass(r.pnlUsd)}`} data-l="PnL">
                  {fmtUsd(r.pnlUsd, { sign: true, compact: Math.abs(r.pnlUsd ?? 0) >= 1e5 })}
                </td>
                <td className="num text-[15px] font-semibold" data-l="Liq. price">
                  {r.liquidationPrice === null ? "none" : fmtPrice(r.liquidationPrice)}
                </td>
                <td className="wide" data-l="Distance to liq.">
                  <div className="dist">
                    <span className="num lvl-text text-[15px] font-semibold">{fmtPct(r.distance)}</span>
                    <span className="pos-badge-col">
                      <RiskBadge level={level} />
                    </span>
                    <DistanceBar distance={r.distance} level={level} className="col-span-full" />
                  </div>
                </td>
                <td className="num" data-l="Burn / h">
                  {r.burnPerHourUsd === null ? "—" : fmtUsd(r.burnPerHourUsd, { sign: true })}
                  {r.burnMethod !== "none" && <span className="sub">{BURN_LABEL[r.burnMethod]}</span>}
                </td>
                <td className="num" data-l="Liq. first">
                  {r.ahead ? (
                    <>
                      {fmtUsd(r.ahead.usd, { compact: true })}
                      <span className="sub">{r.ahead.n.toLocaleString("en-US")} positions</span>
                      <SnapshotAge at={r.aheadAt} />
                    </>
                  ) : (
                    <span className="text-muted">{r.venue === "jupiter" ? "—" : "n/a"}</span>
                  )}
                </td>
                <td className="wide act">
                  <Actions r={r} onAdd={onAddCollateral} canAdd={canAdd} access={access} onAlert={onAlert} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

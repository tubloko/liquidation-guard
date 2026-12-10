"use client";
// Unified positions: ONE table that responds to the width of the card it sits in (container query, .pos in
// app/globals.css): columns from 640 px of card width, stacked rows with a 3-column label grid below. Rows expose
// data-state (safe|risk|liquidated|unknown) and data-level (safe|watch|danger|liquidated|unknown); risk is always
// colour + icon + text.
//
// Multi-wallet seam: a row may carry `wallet` (chip + access). Actions follow the wallet's access:
//   active   -> "Add collateral" (can sign now)
//   mine     -> "Add collateral" (the sheet asks to switch the extension to that account, then continues)
//   watch    -> "Preview" (simulation only; signing needs the owner to connect)
// Hyperliquid rows: "Add margin" + "Reduce" for the owner (EVM wallet), "Preview" for anyone else, and the market link.
import { Fragment, memo } from "react";
import type { UnifiedPosition } from "@kroklabs/core/risk-core/types";
import type { SideSum } from "@kroklabs/core/map/queries";
import type { WalletAccess, WalletTag } from "@/lib/watchlist/types";
import { fmtAge, fmtPct, fmtPrice, fmtUsd } from "@/lib/format";
import { mapFreshness } from "@/lib/data/freshness";
import { DistanceBar, RiskBadge, riskLevel, SidePill } from "@/components/ui/risk";
import { Bell, External, Eye, Flame, Plus } from "@/components/ui/icons";
import { WalletChip } from "@/components/watchlist/WalletChip";
import { Badge } from "@/components/ui/primitives";
import { Button, ButtonLink } from "@/components/ui/Button";
import dynamic from "next/dynamic";
import type { DeRiskProps } from "./DeRiskLine";
// Shown only once the de-risk math (loaded after the page) has a line for a row: fetched with it.
const DeRiskLine = dynamic(() => import("./DeRiskLine"), { ssr: false });

export type Row = UnifiedPosition & { ahead: SideSum | null; aheadAt?: string; wallet?: WalletTag };

/** "snapshot 2.1 h old" under the map-derived numbers once the snapshot is stale. */
function SnapshotAge({ at }: { at?: string }) {
  const f = mapFreshness(at, Date.now());
  if (f.level !== "stale" || f.ageMs === null) return null;
  return (
    <div className="lvl-text whitespace-nowrap text-[11px]" data-level="watch" title="Age of the map snapshot these numbers come from">
      snapshot {fmtAge(f.ageMs)} old
    </div>
  );
}

const BURN_LABEL = { measured: "measured", instant: "≈ current rate", "last-hour": "last hour", "funding-now": "≈ current rate", none: "" } as const;

/** Jupiter rows with exact chain data and a supported collateral token can get the add-collateral action. */
export type CanAdd = (r: Row) => boolean;

interface Props {
  rows: Row[];
  onAddCollateral?: (id: string) => void;
  /** Jupiter: close part of the size (opens the same sheet on its Reduce tab). */
  onReduce?: (id: string) => void;
  canAdd?: CanAdd;
  /** Access of the wallet these rows belong to when rows carry no `wallet` (single-wallet page). Default "watch". */
  access?: WalletAccess;
  /** Jump to / open the alert control for this position's wallet. Hidden when absent. */
  onAlert?: (id: string) => void;
  /** Show the wallet chip on each row (combined multi-wallet list). */
  showWallet?: boolean;
  /** Position to mark (the one an alert link pointed at). */
  highlightId?: string | null;
  /** De-risk lines under the rows closer than the target (lib/derisk/lines.ts). */
  derisk?: DeRiskProps;
}

const pnlClass = (v: number | null) => (v === null || v === 0 ? "" : v > 0 ? "text-long" : "text-short");

function Actions({ r, onAdd, onReduce, canAdd, access, onAlert, full = false }: { r: Row; onAdd?: (id: string) => void; onReduce?: (id: string) => void; canAdd?: CanAdd; access: WalletAccess; onAlert?: (id: string) => void; full?: boolean }) {
  const jup = r.venue === "jupiter" && !!onAdd;
  const ok = jup && (canAdd ? canAdd(r) : true);
  const a = r.wallet?.access ?? access;
  // Hyperliquid: add margin / reduce in the owner's EVM wallet (Preview for anyone else), plus the market's page.
  const hl = r.venue === "hyperliquid" && !!onAdd && (canAdd ? canAdd(r) : true);
  const link = r.venueLink;
  if (!jup && !hl && !onAlert && !link) return null;
  return (
    <div className={`flex items-center gap-1.5 ${full ? "w-full" : "justify-end"}`}>
      {hl &&
        (a === "watch" ? (
          <Button size="sm" className={full ? "flex-1" : undefined} onClick={() => onAdd!(r.id)} title="View only: preview add margin or reduce. Signing needs the owner wallet.">
            <Eye size={13} /> Preview
          </Button>
        ) : (
          <>
            <Button variant="primary" size="sm" className={full ? "flex-1" : undefined} onClick={() => onAdd!(r.id)} title={a === "mine" ? "Add margin: you will be asked to switch to this wallet to sign" : "Add margin to this position"}>
              <Plus size={13} /> Add margin
            </Button>
            {onReduce && (
              <Button size="sm" className={full ? "flex-1" : undefined} onClick={() => onReduce(r.id)} title="Close part of the size">
                Reduce
              </Button>
            )}
          </>
        ))}
      {link && (
        <ButtonLink size="sm" icon={hl} className={full && !hl ? "flex-1" : undefined} href={link} target="_blank" rel="noreferrer" aria-label="Open on Hyperliquid" title="Open on Hyperliquid (new tab)">
          <External size={13} />
          {hl ? null : " Hyperliquid"}
        </ButtonLink>
      )}
      {jup &&
        (a === "watch" ? (
          <Button
            size="sm"
            className={full ? "flex-1" : undefined}
            onClick={() => onAdd!(r.id)}
            disabled={!ok}
            title={ok ? "View only: preview the new liquidation price and simulate. Signing needs the owner wallet." : "Needs on-chain data and SOL/USDC/USDT collateral"}
          >
            <Eye size={13} /> Preview
          </Button>
        ) : (
          <Button
            variant="primary"
            size="sm"
            className={full ? "flex-1" : undefined}
            onClick={() => onAdd!(r.id)}
            disabled={!ok}
            title={ok ? (a === "mine" ? "Add collateral: you will be asked to switch to this wallet to sign" : "Add collateral to this position") : "Needs on-chain data and SOL/USDC/USDT collateral"}
          >
            <Plus size={13} /> Add collateral
          </Button>
        ))}
      {/* The second Jupiter action for the owner; a watcher reaches it through the sheet's tabs. */}
      {jup && ok && a !== "watch" && onReduce && (
        <Button size="sm" className={full ? "flex-1" : undefined} onClick={() => onReduce(r.id)} title="Close part of the size to move the liquidation price away">
          Reduce
        </Button>
      )}
      {onAlert && (
        <Button size="sm" icon onClick={() => onAlert(r.id)} aria-label={`Set an alert for ${r.market} ${r.side}`} title="Set an alert">
          <Bell size={14} />
        </Button>
      )}
    </div>
  );
}

const YES: CanAdd = () => true;
const NO: CanAdd = () => false;

interface RowProps { r: Row; focused: boolean; addable: boolean; access: WalletAccess; showWallet: boolean; onAddCollateral?: (id: string) => void; onReduce?: (id: string) => void; onAlert?: (id: string) => void }

/** What a row shows. Rows are rebuilt from the loader on every tick; a row whose shown values did not change is not re-rendered. */
const rowSig = (r: Row) =>
  [r.id, r.state, r.distance, r.markPrice, r.pnlUsd, r.liquidationPrice, r.sizeUsd, r.collateralUsd, r.entryPrice, r.burnPerHourUsd, r.burnMethod, r.ahead?.usd, r.ahead?.n, r.aheadAt, r.wallet?.access, r.wallet?.label, r.wallet?.color, r.notes.length, r.riskUnverified].join("|");

const PositionRow = memo(
  function PositionRow({ r, focused, addable, access, showWallet, onAddCollateral, onReduce, onAlert }: RowProps) {
    const level = riskLevel(r.state, r.distance);
    // GMTrade (docs/gmtrade.md): an unverified row that would be Safe reads "Unverified"; Watch / Danger / Liquidated
    // keep their level and carry an "Unverified" tag.
    const badge = r.riskUnverified ? "Unverified" : undefined;
    return (
    <tr role="row" data-position={r.id} data-focus={focused || undefined} aria-current={focused || undefined} data-state={r.state} data-level={level} title={r.notes.join("\n")}>
      <td role="cell">
        <div className="flex items-center gap-2">
          <span className="text-[15px] font-semibold tracking-tight">{r.market}</span>
          <SidePill side={r.side} />
          <span className="pos-badge ml-auto">
            <RiskBadge level={level} label={badge} />
          </span>
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-1.5 whitespace-nowrap text-[13px] text-muted">
          {r.account}
          {showWallet && r.wallet && <WalletChip wallet={r.wallet} />}
          {r.unverified && !r.riskUnverified && (
            <Badge level="unknown" data-unverified title={r.unverifiedWhy ?? "Not yet checked against GMTrade's own numbers"}>
              Unverified
            </Badge>
          )}
        </div>
      </td>
      <td role="cell" className="num" data-l="Size · Coll.">
        {fmtUsd(r.sizeUsd, { compact: true })}
        <span className="sub">{r.collateralUsd === null ? "account margin" : fmtUsd(r.collateralUsd, { compact: true })}</span>
      </td>
      <td role="cell" className="num" data-l="Entry · Mark">
        {fmtPrice(r.entryPrice)}
        <span className="sub">{fmtPrice(r.markPrice)}</span>
      </td>
      <td role="cell" className={`num ${pnlClass(r.pnlUsd)}`} data-l="PnL">
        {fmtUsd(r.pnlUsd, { sign: true, compact: Math.abs(r.pnlUsd ?? 0) >= 1e5 })}
      </td>
      <td role="cell" className="num text-[15px] font-semibold" data-l="Liq. price">
        {r.liquidationPrice === null ? "none" : fmtPrice(r.liquidationPrice)}
      </td>
      <td role="cell" className="wide" data-l="Distance">
        <div className="dist">
          <span className="num lvl-text text-[15px] font-semibold">{fmtPct(r.distance)}</span>
          <span className="pos-badge-col">
            <RiskBadge level={level} label={badge} />
          </span>
          <DistanceBar distance={r.distance} level={level} className="col-span-full" />
        </div>
      </td>
      <td role="cell" className="num" data-l="Burn / h" title={r.burnMethod === "measured" ? "Measured" : undefined}>
        {r.burnPerHourUsd === null ? "—" : fmtUsd(r.burnPerHourUsd, { sign: true })}
        {r.burnMethod !== "none" && r.burnMethod !== "measured" && <span className="sub">{BURN_LABEL[r.burnMethod]}</span>}
      </td>
      <td role="cell" className="num" data-l="Before you">
        {r.ahead ? (
          <>
            {fmtUsd(r.ahead.usd, { compact: true })}
            <span className="sub">{r.ahead.n.toLocaleString("en-US")} positions</span>
            <SnapshotAge at={r.aheadAt} />
          </>
        ) : (
          <span className="text-muted">—</span>
        )}
      </td>
      <td role="cell" className="wide act">
        <Actions r={r} onAdd={onAddCollateral} onReduce={onReduce} canAdd={addable ? YES : NO} access={access} onAlert={onAlert} />
      </td>
    </tr>
    );
  },
  (a, b) => a.focused === b.focused && a.addable === b.addable && a.access === b.access && a.showWallet === b.showWallet && a.onAddCollateral === b.onAddCollateral && a.onReduce === b.onReduce && a.onAlert === b.onAlert && rowSig(a.r) === rowSig(b.r),
);

export default function PositionsTable({ rows, onAddCollateral, onReduce, canAdd, access = "watch", onAlert, showWallet = false, highlightId = null, derisk }: Props) {
  return (
    <section aria-label="Positions" className="pos-wrap">
      <table className="pos" role="table">
        <thead role="rowgroup">
          <tr role="row">
            <th role="columnheader">Position</th>
            <th role="columnheader">Size · Coll.</th>
            <th role="columnheader">Entry · Mark</th>
            <th role="columnheader">PnL</th>
            <th role="columnheader">Liq. price</th>
            <th role="columnheader" className="!text-left">Distance</th>
            <th role="columnheader">Burn / h</th>
            <th role="columnheader" title="Same-side Jupiter positions that liquidate before this one (map snapshot)">Before you</th>
            <th role="columnheader">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {rows.map((r) => {
            // Explicit ARIA roles: the stacked layout changes `display`, which would otherwise drop table semantics.
            const line = derisk?.lines.get(r.id);
            return (
              <Fragment key={r.id}>
                <PositionRow r={r} focused={r.id === highlightId} addable={canAdd ? canAdd(r) : true} access={access} showWallet={showWallet} onAddCollateral={onAddCollateral} onReduce={onReduce} onAlert={onAlert} />
                {line && derisk && (
                  <tr role="row" className="derisk" data-level={riskLevel(r.state, r.distance)}>
                    <td role="cell" colSpan={9}>
                      <DeRiskLine id={r.id} line={line} derisk={derisk} open={{ add: onAddCollateral, reduce: onReduce }} />
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

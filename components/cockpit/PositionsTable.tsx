"use client";
// Unified positions: a table from 1024 px, cards below. Rows expose data-state (safe|risk|liquidated|unknown) and
// data-level (safe|watch|danger|liquidated|unknown); risk is always colour + icon + text.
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
    <section aria-label="Positions">
      <div className="card hidden overflow-hidden lg:block">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-line text-left text-[11px] uppercase tracking-wider text-faint">
              <th className="py-2.5 pl-4 pr-2 font-medium">Position</th>
              <th className="whitespace-nowrap py-2.5 pr-3 text-right font-medium">Size · Coll.</th>
              <th className="whitespace-nowrap py-2.5 pr-3 text-right font-medium">Entry · Mark</th>
              <th className="py-2.5 pr-3 text-right font-medium">PnL</th>
              <th className="py-2.5 pr-3 text-right font-medium">Liq. price</th>
              <th className="py-2.5 pr-3 font-medium">Distance to liq.</th>
              <th className="py-2.5 pr-3 text-right font-medium">Burn / h</th>
              <th className="whitespace-nowrap py-2.5 pr-3 text-right font-medium" title="Same-side Jupiter positions that liquidate before this one (market snapshot)">
                Liq. first
              </th>
              <th className="py-2.5 pr-4 text-right font-medium">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const level = riskLevel(r.state, r.distance);
              return (
                <tr key={r.id} data-state={r.state} data-level={level} className="border-b border-line align-middle last:border-0 hover:bg-surface-2/60" title={r.notes.join("\n")}>
                  <td className="relative py-3 pl-4 pr-2">
                    <span className="absolute inset-y-2 left-0 w-[3px] rounded-r bg-[var(--lvl)]" aria-hidden />
                    <div className="flex items-center gap-2">
                      <span className="text-[15px] font-semibold tracking-tight">{r.market}</span>
                      <SidePill side={r.side} />
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 whitespace-nowrap text-xs text-muted">
                      {VENUE[r.venue]} · {r.account}
                      {showWallet && r.wallet && <WalletChip wallet={r.wallet} />}
                    </div>
                  </td>
                  <td className="num py-3 pr-3 text-right">
                    {fmtUsd(r.sizeUsd, { compact: true })}
                    <div className="text-xs text-muted">{r.collateralUsd === null ? "account margin" : fmtUsd(r.collateralUsd, { compact: true })}</div>
                  </td>
                  <td className="num py-3 pr-3 text-right">
                    {fmtPrice(r.entryPrice)}
                    <div className="text-xs text-muted">{fmtPrice(r.markPrice)}</div>
                  </td>
                  <td className={`num whitespace-nowrap py-3 pr-3 text-right ${pnlClass(r.pnlUsd)}`}>{fmtUsd(r.pnlUsd, { sign: true, compact: Math.abs(r.pnlUsd ?? 0) >= 1e5 })}</td>
                  <td className="num py-3 pr-3 text-right text-[15px] font-semibold">{r.liquidationPrice === null ? "none" : fmtPrice(r.liquidationPrice)}</td>
                  <td className="py-3 pr-3">
                    <div className="flex min-w-[150px] items-center gap-2">
                      <span className="num lvl-text w-14 text-[15px] font-semibold">{fmtPct(r.distance)}</span>
                      <RiskBadge level={level} />
                    </div>
                    <DistanceBar distance={r.distance} level={level} className="mt-1.5" />
                  </td>
                  <td className="num py-3 pr-3 text-right">
                    {r.burnPerHourUsd === null ? "—" : fmtUsd(r.burnPerHourUsd, { sign: true })}
                    {r.burnMethod !== "none" && <div className="text-xs text-faint">{BURN_LABEL[r.burnMethod]}</div>}
                  </td>
                  <td className="num py-3 pr-3 text-right">
                    {r.ahead ? (
                      <>
                        {fmtUsd(r.ahead.usd, { compact: true })}
                        <div className="whitespace-nowrap text-xs text-faint">{r.ahead.n.toLocaleString("en-US")} positions</div>
                        <SnapshotAge at={r.aheadAt} />
                      </>
                    ) : (
                      <span className="text-faint">{r.venue === "jupiter" ? "—" : "n/a"}</span>
                    )}
                  </td>
                  <td className="py-3 pr-4">
                    <Actions r={r} onAdd={onAddCollateral} canAdd={canAdd} access={access} onAlert={onAlert} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <ul className="flex flex-col gap-3 lg:hidden">
        {rows.map((r) => {
          const level = riskLevel(r.state, r.distance);
          return (
            <li key={r.id} data-state={r.state} data-level={level} className="card relative overflow-hidden p-4">
              <span className="absolute inset-y-0 left-0 w-[3px] bg-[var(--lvl)]" aria-hidden />
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-base font-semibold tracking-tight">{r.market}</span>
                    <SidePill side={r.side} />
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted">
                    {VENUE[r.venue]} · {r.account}
                    {showWallet && r.wallet && <WalletChip wallet={r.wallet} />}
                  </div>
                </div>
                <RiskBadge level={level} />
              </div>

              <div className="mt-3 flex items-end justify-between gap-3">
                <div>
                  <div className="text-[11px] uppercase tracking-wider text-faint">Liquidation price</div>
                  <div className="num text-2xl font-semibold tracking-tight">{r.liquidationPrice === null ? "none" : fmtPrice(r.liquidationPrice)}</div>
                </div>
                <div className="text-right">
                  <div className="text-[11px] uppercase tracking-wider text-faint">Distance</div>
                  <div className="num lvl-text text-2xl font-semibold tracking-tight">{fmtPct(r.distance)}</div>
                </div>
              </div>
              <DistanceBar distance={r.distance} level={level} className="mt-2" />

              <dl className="num mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 text-[13px]">
                {(
                  [
                    ["Mark", fmtPrice(r.markPrice), ""],
                    ["Entry", fmtPrice(r.entryPrice), ""],
                    ["Size", fmtUsd(r.sizeUsd, { compact: true }), ""],
                    ["Collateral", r.collateralUsd === null ? "account" : fmtUsd(r.collateralUsd, { compact: true }), ""],
                    ["PnL", fmtUsd(r.pnlUsd, { sign: true }), pnlClass(r.pnlUsd)],
                  ] as const
                ).map(([k, v, c]) => (
                  <div key={k} className="flex items-baseline justify-between gap-2">
                    <dt className="font-sans text-muted">{k}</dt>
                    <dd className={c}>{v}</dd>
                  </div>
                ))}
                <div className="flex items-baseline justify-between gap-2">
                  <dt className="flex items-center gap-1 font-sans text-muted">
                    <Flame size={12} /> Burn / h
                  </dt>
                  <dd>{r.burnPerHourUsd === null ? "—" : fmtUsd(r.burnPerHourUsd, { sign: true })}</dd>
                </div>
                {r.venue === "jupiter" && (
                  <div className="col-span-2 flex items-baseline justify-between gap-2 border-t border-line pt-1.5">
                    <dt className="font-sans text-muted">Liquidates first</dt>
                    <dd>
                      {r.ahead ? `${fmtUsd(r.ahead.usd, { compact: true })} · ${r.ahead.n.toLocaleString("en-US")} positions` : "—"}
                      {r.ahead && <SnapshotAge at={r.aheadAt} />}
                    </dd>
                  </div>
                )}
              </dl>
              <div className="mt-3 empty:hidden">
                <Actions r={r} onAdd={onAddCollateral} canAdd={canAdd} access={access} onAlert={onAlert} full />
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

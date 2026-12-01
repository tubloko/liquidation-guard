"use client";
// Unified positions: a table from 768 px, stacked cards below. Rows expose data-state (safe|risk|liquidated|unknown).
import type { UnifiedPosition } from "@/lib/risk-core/types";
import type { SideSum } from "@/lib/data/queries";
import { fmtPct, fmtPrice, fmtUsd } from "@/lib/format";

export type Row = UnifiedPosition & { ahead: SideSum | null };

const VENUE = { jupiter: "Jupiter", phoenix: "Phoenix" } as const;
const BURN_LABEL = { measured: "measured", instant: "≈ at current rate", "last-hour": "last hour", none: "" } as const;

function burnText(r: Row) {
  if (r.burnPerHourUsd === null) return "—";
  return fmtUsd(r.burnPerHourUsd, { sign: true });
}

function aheadText(r: Row) {
  if (!r.ahead) return r.venue === "jupiter" ? "—" : "n/a";
  return `${fmtUsd(r.ahead.usd, { compact: true })} (${r.ahead.n})`;
}

/** Jupiter rows with exact chain data and a supported collateral token can get the add-collateral action. */
export type CanAdd = (r: Row) => boolean;

function AddButton({ r, onAdd, canAdd }: { r: Row; onAdd?: (id: string) => void; canAdd?: CanAdd }) {
  if (!onAdd || r.venue !== "jupiter") return null;
  const ok = canAdd ? canAdd(r) : true;
  return (
    <button
      className="mt-1 rounded border border-[var(--border)] px-2 py-0.5 text-xs hover:bg-[var(--surface)] disabled:opacity-50"
      onClick={() => onAdd(r.id)}
      disabled={!ok}
      title={ok ? "Add collateral to this position" : "Needs on-chain data and SOL/USDC/USDT collateral"}
    >
      Add collateral
    </button>
  );
}

export default function PositionsTable({ rows, onAddCollateral, canAdd }: { rows: Row[]; onAddCollateral?: (id: string) => void; canAdd?: CanAdd }) {
  return (
    <section aria-label="Positions">
      <div className="hidden md:block">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-[var(--border)] text-left text-xs text-[var(--muted)]">
              <th className="py-2 pr-2 font-medium">Position</th>
              <th className="py-2 pr-2 text-right font-medium">Size</th>
              <th className="py-2 pr-2 text-right font-medium">Collateral</th>
              <th className="py-2 pr-2 text-right font-medium">Entry</th>
              <th className="py-2 pr-2 text-right font-medium">Mark</th>
              <th className="py-2 pr-2 text-right font-medium">PnL</th>
              <th className="py-2 pr-2 text-right font-medium">Liq. price</th>
              <th className="py-2 pr-2 text-right font-medium">Distance</th>
              <th className="py-2 pr-2 text-right font-medium">Carry / h</th>
              <th className="py-2 text-right font-medium" title="Same-side Jupiter positions that liquidate before this one (market snapshot)">
                Liquidates first
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} data-state={r.state} className="border-b border-[var(--border)] align-top" title={r.notes.join("\n")}>
                <td className="py-2 pr-2">
                  <div className="flex items-center gap-2">
                    <span className="state-dot inline-block h-2 w-2 shrink-0 rounded-full" aria-hidden />
                    <span className="font-medium">
                      {r.market} {r.side === "long" ? "Long" : "Short"}
                    </span>
                  </div>
                  <div className="pl-4 text-xs text-[var(--muted)]">
                    {VENUE[r.venue]} · {r.account}
                  </div>
                  <div className="pl-4">
                    <AddButton r={r} onAdd={onAddCollateral} canAdd={canAdd} />
                  </div>
                </td>
                <td className="num py-2 pr-2 text-right">{fmtUsd(r.sizeUsd)}</td>
                <td className="num py-2 pr-2 text-right">{r.collateralUsd === null ? <span className="text-[var(--muted)]">account</span> : fmtUsd(r.collateralUsd)}</td>
                <td className="num py-2 pr-2 text-right">{fmtPrice(r.entryPrice)}</td>
                <td className="num py-2 pr-2 text-right">{fmtPrice(r.markPrice)}</td>
                <td className="num py-2 pr-2 text-right">{fmtUsd(r.pnlUsd, { sign: true })}</td>
                <td className="num py-2 pr-2 text-right font-medium">{r.liquidationPrice === null ? "none" : fmtPrice(r.liquidationPrice)}</td>
                <td className="num state-text py-2 pr-2 text-right font-semibold">{fmtPct(r.distance)}</td>
                <td className="num py-2 pr-2 text-right">
                  {burnText(r)}
                  {r.burnMethod !== "none" && <div className="text-xs text-[var(--muted)]">{BURN_LABEL[r.burnMethod]}</div>}
                </td>
                <td className="num py-2 text-right">{aheadText(r)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ul className="flex flex-col gap-3 md:hidden">
        {rows.map((r) => (
          <li key={r.id} data-state={r.state} className="rounded border border-[var(--border)] p-3">
            <div className="flex items-baseline justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="state-dot inline-block h-2 w-2 rounded-full" aria-hidden />
                <span className="font-medium">
                  {r.market} {r.side === "long" ? "Long" : "Short"}
                </span>
              </div>
              <span className="num state-text font-semibold">{fmtPct(r.distance)} to liq.</span>
            </div>
            <div className="mt-1 text-xs text-[var(--muted)]">
              {VENUE[r.venue]} · {r.account}
            </div>
            <dl className="num mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
              <dt className="text-[var(--muted)]">Liq. price</dt>
              <dd className="text-right font-medium">{r.liquidationPrice === null ? "none" : fmtPrice(r.liquidationPrice)}</dd>
              <dt className="text-[var(--muted)]">Mark</dt>
              <dd className="text-right">{fmtPrice(r.markPrice)}</dd>
              <dt className="text-[var(--muted)]">Size</dt>
              <dd className="text-right">{fmtUsd(r.sizeUsd)}</dd>
              <dt className="text-[var(--muted)]">Collateral</dt>
              <dd className="text-right">{r.collateralUsd === null ? "account" : fmtUsd(r.collateralUsd)}</dd>
              <dt className="text-[var(--muted)]">Entry</dt>
              <dd className="text-right">{fmtPrice(r.entryPrice)}</dd>
              <dt className="text-[var(--muted)]">PnL</dt>
              <dd className="text-right">{fmtUsd(r.pnlUsd, { sign: true })}</dd>
              <dt className="text-[var(--muted)]">Carry / h</dt>
              <dd className="text-right">
                {burnText(r)} {r.burnMethod !== "none" && <span className="text-xs text-[var(--muted)]">({BURN_LABEL[r.burnMethod]})</span>}
              </dd>
              {r.venue === "jupiter" && (
                <>
                  <dt className="text-[var(--muted)]">Liquidates first</dt>
                  <dd className="text-right">{aheadText(r)}</dd>
                </>
              )}
            </dl>
            <AddButton r={r} onAdd={onAddCollateral} canAdd={canAdd} />
          </li>
        ))}
      </ul>
    </section>
  );
}

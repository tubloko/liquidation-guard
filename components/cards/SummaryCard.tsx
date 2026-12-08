"use client";
// Wallet summary: open positions, total size, unrealised PnL, burn per hour (the cockpit's former Stat tiles).
import Card from "@/components/card/Card";
import { frame, type CardSlot } from "@/components/card/meta";
import { useBoard } from "@/components/board/context";
import Odometer from "@/components/ui/Odometer";
import { Flame } from "@/components/ui/icons";
import { fmtUsd } from "@/lib/format";
import { lendingTotals } from "@/lib/lending/rows";

export default function SummaryCard(slot: CardSlot) {
  const b = useBoard();
  const t = b.totals;
  const priced = b.rows.filter((r) => r.pnlUsd !== null);
  const pnl = priced.length ? priced.reduce((s, r) => s + (r.pnlUsd ?? 0), 0) : null;
  const lt = lendingTotals(b.lending.rows);
  return (
    <Card {...frame("summary", slot)} title={b.only ? "Wallet summary" : "Summary of all wallets"} state={b.loadingFirst ? "loading" : "live"} notice={b.incomplete ? <span><b className="font-semibold">Totals cover only the wallets that were read.</b> {b.incomplete}</span> : undefined}>
      <section className="stats" aria-label={b.only ? "Totals" : "Totals across wallets"} data-testid="totals">
        <div className="tile" data-testid="total-positions" data-value={t.positions}>
          <div className="k">Open positions</div>
          <div className="v num">
            <Odometer text={String(t.positions)} />
          </div>
          <div className="s">{b.only ? "Jupiter Perps + Phoenix" : `across ${t.wallets} of ${b.addresses.length} wallets`}</div>
        </div>
        <div className="tile" data-testid="total-size" data-value={t.size}>
          <div className="k">Total size</div>
          <div className="v num">
            <Odometer text={fmtUsd(t.size, { compact: true })} />
          </div>
        </div>
        <div className="tile" data-testid="total-pnl" data-value={pnl ?? undefined}>
          <div className="k">Unrealised PnL</div>
          <div className="v num">{pnl === null ? "—" : <Odometer text={fmtUsd(pnl, { sign: true, compact: Math.abs(pnl) >= 1e5 })} value={pnl} />}</div>
          {pnl !== null && priced.length < b.rows.length && <div className="s">{b.rows.length - priced.length} without a mark</div>}
        </div>
        <div className="tile" data-testid="total-burn" data-value={t.burn ?? undefined}>
          <div className="k">
            <Flame size={12} /> Burn per hour
          </div>
          <div className="v num">{t.burn === null ? "—" : <Odometer text={fmtUsd(t.burn, { sign: true })} />}</div>
          {t.burn !== null && <div className="s">{t.burn >= 0 ? "fees + funding you pay" : "net funding you receive"}</div>}
        </div>
        <div className="tile" data-testid="total-borrowed" data-value={b.lending.rows.length ? lt.debtUsd : undefined}>
          <div className="k">Borrowed</div>
          <div className="v num">{b.lending.loading && !b.lending.rows.length ? "…" : b.lending.rows.length ? <Odometer text={fmtUsd(lt.debtUsd, { compact: true })} /> : "—"}</div>
          <div className="s">
            {b.lending.rows.length
              ? `${lt.positions} borrow position${lt.positions === 1 ? "" : "s"} · ${fmtUsd(lt.collateralUsd, { compact: true })} collateral${lt.unpriced ? ` · ${lt.unpriced} unpriced` : ""}`
              : b.lending.state.problem
                ? "lending could not be fully read"
                : "Kamino · marginfi · Jupiter Lend"}
          </div>
        </div>
      </section>
    </Card>
  );
}

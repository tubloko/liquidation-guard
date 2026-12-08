"use client";
// Summary: positions, size, PnL, burn / h, borrowed (the cockpit's former Stat tiles).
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
    <Card {...frame("summary", slot)} state={b.loadingFirst ? "loading" : "live"} notice={b.incomplete ? <span><b className="font-semibold">Totals cover only the wallets that were read.</b> {b.incomplete}</span> : undefined}>
      <section className="stats" aria-label={b.only ? "Totals" : "Totals across wallets"} data-testid="totals">
        <div className="tile" data-testid="total-positions" data-value={t.positions}>
          <div className="k">Positions</div>
          <div className="v num">
            <Odometer text={String(t.positions)} />
          </div>
          {!b.only && t.wallets < b.addresses.length && <div className="s">{t.wallets} of {b.addresses.length} wallets read</div>}
        </div>
        <div className="tile" data-testid="total-size" data-value={t.size}>
          <div className="k">Size</div>
          <div className="v num">
            <Odometer text={fmtUsd(t.size, { compact: true })} />
          </div>
        </div>
        <div className="tile" data-testid="total-pnl" data-value={pnl ?? undefined}>
          <div className="k">PnL</div>
          <div className="v num">{pnl === null ? "—" : <Odometer text={fmtUsd(pnl, { sign: true, compact: Math.abs(pnl) >= 1e5 })} value={pnl} />}</div>
          {pnl !== null && priced.length < b.rows.length && <div className="s">{b.rows.length - priced.length} without a mark</div>}
        </div>
        <div className="tile" data-testid="total-burn" data-value={t.burn ?? undefined}>
          <div className="k">
            <Flame size={12} /> Burn / h
          </div>
          <div className="v num">{t.burn === null ? "—" : <Odometer text={fmtUsd(t.burn, { sign: true })} />}</div>
          {t.burn !== null && <div className="s">{t.burn >= 0 ? "you pay" : "you receive"}</div>}
        </div>
        <div className="tile" data-testid="total-borrowed" data-value={b.lending.rows.length ? lt.debtUsd : undefined}>
          <div className="k">Borrowed</div>
          <div className="v num">{b.lending.loading && !b.lending.rows.length ? "…" : b.lending.rows.length ? <Odometer text={fmtUsd(lt.debtUsd, { compact: true })} /> : "—"}</div>
          {(b.lending.rows.length > 0 || b.lending.state.problem) && (
            <div className="s">
              {b.lending.rows.length
                ? `${lt.positions} position${lt.positions === 1 ? "" : "s"} · ${fmtUsd(lt.collateralUsd, { compact: true })} collateral${lt.unpriced ? ` · ${lt.unpriced} unpriced` : ""}`
                : "lending could not be fully read"}
            </div>
          )}
        </div>
      </section>
    </Card>
  );
}

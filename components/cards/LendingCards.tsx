"use client";
// Lending cards. "Lending levels": borrower debt liquidated by a 5% / 10% SOL move and the step-area chart, from
// the market-wide lending snapshot. "Borrow positions": the watched wallets' own positions on Kamino, marginfi and
// Jupiter Lend (packages/core/src/lending/wallet.ts, loaded by the cockpit like the perps positions; docs/lending-positions.md).
import { Fragment, useState } from "react";
import Card, { type CardState } from "@/components/card/Card";
import { frame, type CardSlot } from "@/components/card/meta";
import LiquidationHistogram from "@/components/map/LiquidationHistogram";
import LendingBoundary from "@/components/map/LendingBoundary";
import { ArrowDown, ArrowUp, Eye, Plus, Reset } from "@/components/ui/icons";
import { lendLabel } from "./ClosestCard";
import AskChip from "@/components/ask/AskChip";
import { usePolling } from "@/lib/hooks/usePolling";
import { fetchLendingMap } from "@/lib/data/fetchMap";
import { lendingFreshness } from "@/lib/data/freshness";
import { LENDING_PROTOCOLS, oldestPartAt } from "@/lib/data/lendingSchema";
import { liquidatedWithin } from "@kroklabs/core/map/queries";
import { fmtAge, fmtPct, fmtPrice, fmtUsd } from "@/lib/format";
import { useMarketMap } from "./MapCards";
import { useBoard } from "@/components/board/context";
import { DistanceBar, RiskBadge, riskLevel } from "@/components/ui/risk";
import { WalletChip } from "@/components/watchlist/WalletChip";
import type { LendingRow } from "@/lib/lending/rows";
import { positionPair, PROTOCOL_NAME, RULE } from "@/lib/lending/labels";
import type { LendingLeg, Trigger } from "@kroklabs/core/lending/wallet";
import { Badge, Tile, Well } from "@/components/ui/primitives";
import { Button } from "@/components/ui/Button";
import dynamic from "next/dynamic";
import type { DeRiskProps } from "@/components/cockpit/DeRiskLine";
const DeRiskLine = dynamic(() => import("@/components/cockpit/DeRiskLine"), { ssr: false });

export function LendingLevelsCard(slot: CardSlot) {
  const poll = usePolling("lending:SOL", (s) => fetchLendingMap("SOL", s), 300_000);
  // A lending snapshot whose rendering threw is ignored until the next poll brings a new one (as on the map page).
  const [broken, setBroken] = useState<unknown>(null);
  const perps = useMarketMap("SOL");
  const raw = poll.data && poll.data !== broken ? poll.data : null;
  const f = lendingFreshness(raw ? oldestPartAt(raw) : null, Date.now());
  const lending = raw && (f.level === "fresh" || f.level === "stale") ? raw : null;
  const mark = perps.mark ?? lending?.mark ?? null;
  const failed = !lending && !poll.loading;
  const state: CardState = lending && mark !== null ? (f.level === "stale" ? "stale" : "live") : failed ? "error" : "loading";
  return (
    <Card
      {...frame("lendlvl", slot)}
      state={state}
      staleFor={f.ageMs !== null ? fmtAge(f.ageMs) : undefined}
      age={f.ageMs !== null ? <span className="num">{fmtAge(f.ageMs)}</span> : undefined}
      message={{ title: "Lending levels unavailable", text: raw && !lending ? "Snapshot older than 24 h." : `${poll.error ? `${poll.error}. ` : ""}Retrying.` }}
      onRetry={poll.refresh}
    >
      {lending && mark !== null && (
        <LendingBoundary resetKey={lending} onError={() => setBroken(poll.data ?? null)}>
          <div className="stats" data-testid="lending-levels">
            {[0.05, 0.1].map((p) => {
              const w = liquidatedWithin(lending, mark, p);
              return (
                <Tile key={p}>
                  <div className="k">{p * 100}% SOL move<span className="sr-only">: lending debt liquidated</span></div>
                  <div className="v num flex items-center gap-1.5 text-lend-down">
                    <ArrowDown size={14} className="shrink-0" /> {fmtUsd(w.long.usd, { compact: true })}
                  </div>
                  <div className="s num">{w.long.n.toLocaleString("en-US")} borrowers<span className="sr-only"> if SOL falls</span></div>
                  <div className="s num mt-1 flex items-center gap-1">
                    <ArrowUp size={12} className="shrink-0 text-lend-up" /> {fmtUsd(w.short.usd, { compact: true })}<span className="sr-only"> · {w.short.n.toLocaleString("en-US")} borrowers if SOL rises</span>
                  </div>
                </Tile>
              );
            })}
          </div>
          {perps.map && (
            <Well>
              <LiquidationHistogram map={perps.map} mark={mark} windowPct={0.25} height={slot.size === "l" ? 220 : 170} compact lending={lending} mode="lending" />
            </Well>
          )}
        </LendingBoundary>
      )}
    </Card>
  );
}

/** Per-wallet borrow positions on Kamino, marginfi and Jupiter Lend (packages/core/src/lending/wallet.ts), read by the cockpit. */
export function BorrowPositionsCard(slot: CardSlot) {
  const b = useBoard();
  const L = b.lending;
  const rows = L.rows;
  const st = L.state;
  const allFailed = st.total > 0 && LENDING_PROTOCOLS.every((p) => (st.failed[p] ?? 0) === st.total);
  // Fail closed (as the venue cards): a protocol that failed with nothing to show is an ERROR, never "no positions".
  const state: CardState =
    L.loading || st.card.state === "loading" || (rows.length === 0 && st.pending > 0 && !st.problem)
      ? "loading"
      : st.card.state === "error" || (rows.length === 0 && (st.card.state === "degraded" || allFailed || Object.keys(st.failed).length > 0))
        ? "error"
        : rows.length === 0
          ? "empty"
          : st.card.state === "degraded" && st.card.stale > 0
            ? "stale"
            : "live";
  const first = rows.find((r) => r.state !== "unknown") ?? rows[0];
  return (
    <Card
      {...frame("borrow", slot)}
      state={state}
      level={state === "live" && first ? riskLevel(first.state, first.distance ?? first.buffer) : undefined}
      staleFor={st.card.state === "degraded" && st.card.ageMs !== null ? fmtAge(st.card.ageMs) : undefined}
      age={rows.length ? <span className="num">{rows.length}</span> : undefined}
      notice={
        st.problem || st.pendingNote ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              {st.problem && <b className="font-semibold">{st.problem}.</b>} {st.pendingNote ? `${st.pendingNote}. ` : ""}Positions there may be missing.
            </span>
            <Button size="sm" onClick={L.retryAll}>
              <Reset size={13} /> Retry
            </Button>
          </div>
        ) : undefined
      }
      message={
        state === "error"
          ? { title: "Borrow positions could not be read", text: `${st.problem ?? "The lending reads failed"}. Open borrow positions may be missing. Retrying.` }
          : {
              text: `No borrow positions on Kamino, marginfi (main group) or Jupiter Lend.${L.depositOnly ? ` ${L.depositOnly} deposit-only account${L.depositOnly === 1 ? "" : "s"} not shown.` : ""}`,
            }
      }
      onRetry={L.retryAll}
    >
      <BorrowTable rows={rows} showWallet={!b.only} highlightId={b.highlight ?? null} onAct={b.lendingAction} canAct={b.canActLending} derisk={b.derisk} />
    </Card>
  );
}

const NOT_PARITY_CHECKED = "Unverified: only Kamino's main market was compared with Kamino's own numbers.";

const TRIGGER_TEXT: Record<Trigger, string> = {
  "sol-down": "if SOL falls to",
  "sol-up": "if SOL rises to",
  past: "past the threshold now",
  hedged: "no SOL trigger",
  "no-sol-leg": "SOL does not move it",
  jlp: "JLP leg (SOL share not modelled)",
  unpriced: "unpriced",
  "in-liquidation": "in liquidation",
};

const legsText = (legs: LendingLeg[]) =>
  legs
    .slice(0, 2)
    .map((l) => `${l.amount >= 1000 ? l.amount.toLocaleString("en-US", { maximumFractionDigits: 0 }) : l.amount.toLocaleString("en-US", { maximumSignificantDigits: 4 })} ${l.symbol}`)
    .join(" + ") + (legs.length > 2 ? ` + ${legs.length - 2} more` : "");

/** Lending rows in the positions-table shell (.pos: columns from 640 px of card width, stacked rows below). */
export function BorrowTable({ rows, showWallet, highlightId, onAct, canAct, derisk }: { rows: LendingRow[]; showWallet: boolean; highlightId: string | null; onAct?: (rowId: string) => void; canAct?: (r: LendingRow) => boolean; derisk?: DeRiskProps }) {
  if (!rows.length) return null;
  return (
    <section aria-label="Borrow positions" className="pos-wrap" data-testid="borrow-positions">
      <table className="pos" role="table">
        <thead role="rowgroup">
          <tr role="row">
            <th role="columnheader">Position</th>
            <th role="columnheader">Collateral</th>
            <th role="columnheader">Debt</th>
            <th role="columnheader" title="Weighted collateral / weighted debt under the protocol's own rule: 1.00 = liquidation">Health</th>
            <th role="columnheader">Liq. SOL price</th>
            <th role="columnheader" className="!text-left">Distance</th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {rows.map((r) => {
            const line = derisk?.lines.get(r.rowId);
            return (
              <Fragment key={r.rowId}>
                <BorrowRow r={r} showWallet={showWallet} focused={r.rowId === highlightId} onAct={onAct && canAct?.(r) ? onAct : undefined} />
                {line && derisk && (
                  <tr role="row" className="derisk" data-level={riskLevel(r.state, line.metric === "buffer" ? r.buffer : r.distance)}>
                    <td role="cell" colSpan={6}>
                      <DeRiskLine id={r.rowId} line={line} derisk={derisk} open={{ lend: onAct && canAct?.(r) ? onAct : undefined }} />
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

function BorrowRow({ r, showWallet, focused, onAct }: { r: LendingRow; showWallet: boolean; focused: boolean; onAct?: (rowId: string) => void }) {
  const sol = r.trigger === "sol-down" || r.trigger === "sol-up";
  // SOL distance where a SOL price triggers it; otherwise the health buffer (labelled as such), never a guess.
  const shown = r.state === "unknown" ? null : sol || r.trigger === "past" ? r.distance : r.buffer;
  const level = riskLevel(r.state, shown);
  return (
    <tr role="row" data-position={r.rowId} data-focus={focused || undefined} aria-current={focused || undefined} data-state={r.state} data-level={level} data-trigger={r.trigger} title={[...r.notes, RULE[r.protocol]].join("\n")}>
      <td role="cell">
        <div className="flex items-center gap-2">
          <span className="text-[15px] font-semibold tracking-tight">{positionPair(r)}</span>
          <span className="pos-badge ml-auto">
            <RiskBadge level={level} />
          </span>
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-1.5 whitespace-nowrap text-[13px] text-muted">
          {PROTOCOL_NAME[r.protocol]} · {r.market}
          {showWallet && r.wallet && <WalletChip wallet={r.wallet} />}
          {r.notParityChecked && (
            <Badge level="unknown" data-not-parity-checked title={NOT_PARITY_CHECKED}>
              Unverified
            </Badge>
          )}
          {r.stalePrice && r.priceAgeS !== null && (
            <Badge level="watch" data-stale-price>
              stale price · {fmtAge(r.priceAgeS * 1000)} old
            </Badge>
          )}
        </div>
        {r.protocol === "jlend" && <div className="mt-0.5 whitespace-normal text-[11px] text-ink" data-pricing-note>Kamino oracle prices (±0.3%)</div>}
        {onAct && (
          <Button variant={lendLabel(r.wallet?.access) === "Preview" ? "secondary" : "primary"} size="sm" className="mt-1.5" onClick={() => onAct(r.rowId)} data-testid="lending-act" aria-label={`${lendLabel(r.wallet?.access)}: ${positionPair(r)}`}>
            {lendLabel(r.wallet?.access) === "Preview" ? <Eye size={13} /> : <Plus size={13} />}
            {lendLabel(r.wallet?.access)}
          </Button>
        )}
        {r.protocol === "kamino" && (
          <span className="ml-1.5 inline-flex">
            <AskChip owner={r.owner} rowId={r.rowId} question={`What does repaying $200 change for my ${positionPair(r)} loan?`} />
          </span>
        )}
      </td>
      <td role="cell" className="num" data-l="Collateral">
        {fmtUsd(r.collateralUsd, { compact: true })}
        <span className="sub">{legsText(r.collateral)}</span>
      </td>
      <td role="cell" className="num" data-l="Debt">
        {fmtUsd(r.debtUsd, { compact: true })}
        <span className="sub">{legsText(r.debt)}</span>
      </td>
      <td role="cell" className="num" data-l="Health">
        {r.health === null ? "—" : `${r.health.toFixed(2)}×`}
        <span className="sub">{r.ltv !== null && r.liqLtv !== null ? `LTV ${fmtPct(r.ltv)} / liq. ${fmtPct(r.liqLtv)}` : r.health !== null ? "maint. assets / liabilities" : ""}</span>
      </td>
      <td role="cell" className="num text-[15px] font-semibold" data-l="Liq. SOL price">
        {sol ? fmtPrice(r.liqPrice) : <span className="text-[13px] font-normal text-muted">{TRIGGER_TEXT[r.trigger]}</span>}
        {sol && <span className="sub font-normal">{TRIGGER_TEXT[r.trigger]}</span>}
      </td>
      <td role="cell" className="wide" data-l={sol || r.trigger === "past" ? "Distance" : "Health buffer"}>
        <div className="dist">
          <span className="num lvl-text text-[15px] font-semibold">{r.state === "unknown" ? "—" : fmtPct(shown)}</span>
          <span className="pos-badge-col">
            <RiskBadge level={level} />
          </span>
          <DistanceBar distance={shown} level={level} className="col-span-full" />
          {!sol && r.trigger !== "past" && r.state !== "unknown" && <span className="col-span-full text-[11px] text-muted">health buffer, not a SOL move</span>}
        </div>
      </td>
    </tr>
  );
}

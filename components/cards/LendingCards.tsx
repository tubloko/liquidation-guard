"use client";
// Lending cards. "Lending levels": borrower debt liquidated by a 5% / 10% SOL move and the step-area chart, from
// the market-wide lending snapshot. "Borrow positions": the watched wallets' own positions on Kamino, marginfi and
// Jupiter Lend (lib/lending/wallet.ts, loaded by the cockpit like the perps positions; docs/lending-positions.md).
import { useState } from "react";
import Card, { type CardState } from "@/components/card/Card";
import { frame, type CardSlot } from "@/components/card/meta";
import LiquidationHistogram from "@/components/map/LiquidationHistogram";
import LendingBoundary from "@/components/map/LendingBoundary";
import { ArrowDown, ArrowUp, Reset } from "@/components/ui/icons";
import { usePolling } from "@/lib/hooks/usePolling";
import { fetchLendingMap } from "@/lib/data/fetchMap";
import { lendingFreshness } from "@/lib/data/freshness";
import { LENDING_PROTOCOLS, oldestPartAt, PROTOCOL_LABEL } from "@/lib/data/lendingSchema";
import { liquidatedWithin } from "@/lib/data/queries";
import { fmtAge, fmtPct, fmtPrice, fmtUsd } from "@/lib/format";
import { useMarketMap } from "./MapCards";
import { useBoard } from "@/components/board/context";
import { DistanceBar, RiskBadge, riskLevel } from "@/components/ui/risk";
import { WalletChip } from "@/components/watchlist/WalletChip";
import type { LendingRow } from "@/lib/lending/rows";
import { positionPair, PROTOCOL_NAME, RULE } from "@/lib/lending/labels";
import type { LendingLeg, Trigger } from "@/lib/lending/wallet";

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
  const parts = lending ? LENDING_PROTOCOLS.filter((p) => lending.protocols[p]) : [];
  return (
    <Card
      {...frame("lendlvl", slot)}
      {...(parts.length ? { venue: `SOL · ${parts.map((p) => PROTOCOL_LABEL[p].replace(" (main market)", "")).join(" · ")}` } : null)}
      state={state}
      staleFor={f.ageMs !== null ? fmtAge(f.ageMs) : undefined}
      age={f.ageMs !== null ? <span className="num">{fmtAge(f.ageMs)}</span> : undefined}
      message={{ title: "Lending levels unavailable", text: raw && !lending ? "The lending snapshot is older than 24 h, so it is not shown." : `The lending snapshot could not be loaded${poll.error ? ` (${poll.error})` : ""}. It retries on its own.` }}
      onRetry={poll.refresh}
    >
      {lending && mark !== null && (
        <LendingBoundary resetKey={lending} onError={() => setBroken(poll.data ?? null)}>
          <div className="stats" data-testid="lending-levels">
            {[0.05, 0.1].map((p) => {
              const w = liquidatedWithin(lending, mark, p);
              return (
                <div key={p} className="tile">
                  <div className="k">Debt liquidated by a {p * 100}% move</div>
                  <div className="v num flex items-center gap-1.5 text-lend-down">
                    <ArrowDown size={14} className="shrink-0" /> {fmtUsd(w.long.usd, { compact: true })}
                  </div>
                  <div className="s num">{w.long.n.toLocaleString("en-US")} borrowers if SOL falls</div>
                  <div className="s num mt-1 flex items-center gap-1">
                    <ArrowUp size={12} className="shrink-0 text-lend-up" /> {fmtUsd(w.short.usd, { compact: true })} · {w.short.n.toLocaleString("en-US")} if it rises
                  </div>
                </div>
              );
            })}
          </div>
          {perps.map && (
            <div className="well">
              <LiquidationHistogram map={perps.map} mark={mark} windowPct={0.25} height={slot.size === "l" ? 220 : 170} compact lending={lending} mode="lending" />
            </div>
          )}
        </LendingBoundary>
      )}
    </Card>
  );
}

/** Per-wallet borrow positions on Kamino, marginfi and Jupiter Lend (lib/lending/wallet.ts), read by the cockpit. */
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
  const shown = LENDING_PROTOCOLS.filter((p) => rows.some((r) => r.protocol === p));
  const c = L.calls;
  return (
    <Card
      {...frame("borrow", slot)}
      venue="Kamino · marginfi · Jupiter Lend"
      state={state}
      level={state === "live" && first ? riskLevel(first.state, first.distance ?? first.buffer) : undefined}
      staleFor={st.card.state === "degraded" && st.card.ageMs !== null ? fmtAge(st.card.ageMs) : undefined}
      age={rows.length ? <span className="num">{rows.length}</span> : undefined}
      notice={
        st.problem || st.pendingNote ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              {st.problem && <b className="font-semibold">{st.problem}.</b>} {st.pendingNote ? `${st.pendingNote}. ` : ""}Positions there may be missing from this list; nothing was guessed.
            </span>
            <button className="btn btn-sm" onClick={L.retryAll}>
              <Reset size={13} /> Retry
            </button>
          </div>
        ) : undefined
      }
      message={
        state === "error"
          ? { title: "Borrow positions could not be read", text: `${st.problem ?? "The lending reads failed"}. There may be open borrow positions that are not shown. Nothing was guessed; it retries on its own.` }
          : {
              title: "No borrow positions",
              text: `No debt on Kamino, marginfi (main group) or Jupiter Lend${b.only ? " for this wallet" : " in the watched wallets"}.${L.depositOnly ? ` ${L.depositOnly} deposit-only account${L.depositOnly === 1 ? "" : "s"} (no debt) not shown.` : ""}`,
            }
      }
      onRetry={L.retryAll}
      provenance={
        <>
          Each protocol&apos;s own liquidation rule on its own prices, decoded from chain; distance = the SOL move to that threshold. Values refresh every 20 s while this tab is visible; new
          positions appear within ~5 min (Retry lists them now)
          {c.at ? ` · last refresh: ${c.gma} account read${c.gma === 1 ? "" : "s"}${c.gpa + c.tok ? ` + ${c.gpa + c.tok} listing scan${c.gpa + c.tok === 1 ? "" : "s"}` : ""} for ${c.wallets} wallet${c.wallets === 1 ? "" : "s"}` : ""}.
        </>
      }
    >
      <BorrowTable rows={rows} showWallet={!b.only} highlightId={b.highlight ?? null} />
      {shown.length > 0 && (
        <details className="text-xs text-muted">
          <summary className="cursor-pointer select-none">How {shown.map((p) => PROTOCOL_NAME[p]).join(", ")} liquidate{shown.length === 1 ? "s" : ""}</summary>
          <ul className="mt-1.5 flex list-disc flex-col gap-1 pl-4">
            {shown.map((p) => (
              <li key={p}>
                <b className="font-medium text-ink">{PROTOCOL_NAME[p]}:</b> {RULE[p]}
              </li>
            ))}
            {L.depositOnly > 0 && <li>{L.depositOnly} deposit-only account{L.depositOnly === 1 ? "" : "s"} (no debt) not listed.</li>}
          </ul>
        </details>
      )}
    </Card>
  );
}

const NOT_PARITY_CHECKED =
  "Kamino markets other than the main market are read with the same rule and their own reserves, but only the main market was compared with Kamino's own API (docs/lending-positions.md).";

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
export function BorrowTable({ rows, showWallet, highlightId }: { rows: LendingRow[]; showWallet: boolean; highlightId: string | null }) {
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
            <th role="columnheader" className="!text-left">Distance to liq.</th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {rows.map((r) => (
            <BorrowRow key={r.rowId} r={r} showWallet={showWallet} focused={r.rowId === highlightId} />
          ))}
        </tbody>
      </table>
    </section>
  );
}

function BorrowRow({ r, showWallet, focused }: { r: LendingRow; showWallet: boolean; focused: boolean }) {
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
        <div className="mt-1 flex flex-wrap items-center gap-1.5 whitespace-nowrap text-xs text-muted">
          {PROTOCOL_NAME[r.protocol]} · {r.market}
          {showWallet && r.wallet && <WalletChip wallet={r.wallet} />}
          {r.notParityChecked && (
            <span className="badge" data-level="unknown" data-not-parity-checked title={NOT_PARITY_CHECKED}>
              not parity-checked
            </span>
          )}
          {r.stalePrice && r.priceAgeS !== null && (
            <span className="badge" data-level="watch" data-stale-price>
              stale price · {fmtAge(r.priceAgeS * 1000)} old
            </span>
          )}
        </div>
        {r.notParityChecked && <div className="mt-0.5 whitespace-normal text-[11px] text-muted">Not parity-checked: only Kamino&apos;s main market was compared with Kamino&apos;s own numbers.</div>}
        {r.protocol === "jlend" && <div className="mt-0.5 whitespace-normal text-[11px] text-muted">Priced with Kamino oracle prices, not Jupiter Lend&apos;s own (±0.3%).</div>}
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
      <td role="cell" className="wide" data-l={sol || r.trigger === "past" ? "Distance to liq." : "Health buffer"}>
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

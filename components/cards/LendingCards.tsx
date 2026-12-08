"use client";
// Lending cards. "Lending levels": borrower debt liquidated by a 5% / 10% SOL move and the step-area chart, from
// the market-wide lending snapshot. "Borrow positions": per-wallet lending positions, PLANNED (SPEC R7): the
// per-wallet readers do not exist yet, so the card says so and shows no rows.
import { useState } from "react";
import Card, { type CardState } from "@/components/card/Card";
import { frame, type CardSlot } from "@/components/card/meta";
import LiquidationHistogram from "@/components/map/LiquidationHistogram";
import LendingBoundary from "@/components/map/LendingBoundary";
import { ArrowDown, ArrowUp } from "@/components/ui/icons";
import { usePolling } from "@/lib/hooks/usePolling";
import { fetchLendingMap } from "@/lib/data/fetchMap";
import { lendingFreshness } from "@/lib/data/freshness";
import { LENDING_PROTOCOLS, oldestPartAt, PROTOCOL_LABEL } from "@/lib/data/lendingSchema";
import { liquidatedWithin } from "@/lib/data/queries";
import { fmtAge, fmtUsd } from "@/lib/format";
import { useMarketMap } from "./MapCards";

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

export function BorrowPositionsCard(slot: CardSlot) {
  return (
    <Card
      {...frame("borrow", slot)}
      state="planned"
      message={{
        title: "Your borrow positions are not read yet",
        text: "Per-wallet debt, collateral and the SOL price that liquidates it (Kamino, marginfi, Jupiter Lend, Save) need wallet readers that do not exist yet. The market-wide levels in “Lending levels” are live. No sample numbers are shown here.",
      }}
    />
  );
}

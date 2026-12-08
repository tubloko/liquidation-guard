"use client";
// Positions of one venue: the positions table inside a card. The table stacks its rows when the CARD is narrow.
import Card, { type CardState } from "@/components/card/Card";
import { frame, type CardSlot } from "@/components/card/meta";
import { useBoard } from "@/components/board/context";
import PositionsTable from "@/components/cockpit/PositionsTable";
import { riskLevel } from "@/components/ui/risk";
import { fmtAge } from "@/lib/format";
import type { Venue } from "@/lib/risk-core/types";

const NAME: Record<Venue, string> = { jupiter: "Jupiter Perps", phoenix: "Phoenix" };

function PositionsCard({ venue, slot }: { venue: Venue; slot: CardSlot }) {
  const b = useBoard();
  const rows = b.rows.filter((r) => r.venue === venue);
  const v = b.venues[venue];
  const state: CardState = b.loadingFirst || v.state === "loading" ? "loading" : v.state === "error" ? "error" : rows.length === 0 ? "empty" : v.state === "stale" ? "stale" : "live";
  const first = rows.find((r) => r.state !== "unknown") ?? rows[0];
  return (
    <Card
      {...frame(venue === "jupiter" ? "jup" : "phx", slot)}
      state={state}
      level={state === "live" && first ? riskLevel(first.state, first.distance) : undefined}
      staleFor={v.state === "stale" ? fmtAge(v.ageMs) : undefined}
      age={rows.length ? <span className="num">{rows.length}</span> : undefined}
      message={
        state === "error"
          ? { title: `Could not read ${NAME[venue]}`, text: `${v.state === "error" ? v.error : ""}. Nothing was guessed; it retries on its own.` }
          : { text: `No open positions on ${NAME[venue]}${b.only ? " for this wallet" : " in the watched wallets"}.` }
      }
      onRetry={b.retryAll}
    >
      <PositionsTable rows={rows} onAddCollateral={b.addCollateral} canAdd={b.canAdd} onAlert={b.onRowAlert} showWallet={!b.only} />
    </Card>
  );
}

export const JupiterPositionsCard = (slot: CardSlot) => <PositionsCard venue="jupiter" slot={slot} />;
export const PhoenixPositionsCard = (slot: CardSlot) => <PositionsCard venue="phoenix" slot={slot} />;

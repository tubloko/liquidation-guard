"use client";
// Positions of one venue: the positions table inside a card. The table stacks its rows when the CARD is narrow.
import Card, { type CardState } from "@/components/card/Card";
import { frame, type CardSlot } from "@/components/card/meta";
import { useBoard } from "@/components/board/context";
import PositionsTable from "@/components/cockpit/PositionsTable";
import { riskLevel } from "@/components/ui/risk";
import { Reset } from "@/components/ui/icons";
import { venueProblem } from "@/lib/multi/venueState";
import { fmtAge } from "@/lib/format";
import type { Venue } from "@kroklabs/core/risk-core/types";
import { Button } from "@/components/ui/Button";

const NAME: Record<Venue, string> = { jupiter: "Jupiter Perps", phoenix: "Phoenix", gmtrade: "GMTrade", hyperliquid: "Hyperliquid" };
const CARD = { jupiter: "jup", phoenix: "phx", gmtrade: "gmt", hyperliquid: "hl" } as const;

function PositionsCard({ venue, slot }: { venue: Venue; slot: CardSlot }) {
  const b = useBoard();
  const rows = b.rows.filter((r) => r.venue === venue);
  const v = b.venues[venue];
  const problem = venueProblem(NAME[venue], v);
  // Order matters (fail closed): a venue that failed for some wallet and has no rows to show is an ERROR, never
  // "No open positions"; "empty" is only reached when every wallet's read of this venue succeeded.
  const state: CardState =
    b.loadingFirst || v.state === "loading" ? "loading" : v.state === "error" || (v.state === "degraded" && rows.length === 0) ? "error" : rows.length === 0 ? "empty" : v.state === "degraded" && v.stale > 0 ? "stale" : "live";
  const first = rows.find((r) => r.state !== "unknown") ?? rows[0];
  return (
    <Card
      {...frame(CARD[venue], slot)}
      state={state}
      level={state === "live" && first ? riskLevel(first.state, first.distance) : undefined}
      staleFor={v.state === "degraded" && v.ageMs !== null ? fmtAge(v.ageMs) : undefined}
      notice={
        v.state === "degraded" ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              <b className="font-semibold">{problem}.</b> {v.missing > 0 ? "Their positions are not in this list" : "Their rows are from an earlier read and shown as Unknown"}
              {v.missing > 0 && v.stale > 0 ? "; some rows are from an earlier read" : ""}. <span className="text-muted">{v.error}</span>
            </span>
            <Button size="sm" onClick={b.retryAll}>
              <Reset size={13} /> Retry
            </Button>
          </div>
        ) : undefined
      }
      age={rows.length ? <span className="num">{rows.length}</span> : undefined}
      message={
        state === "error"
          ? { title: problem ?? `Could not read ${NAME[venue]}`, text: `${v.state === "error" || v.state === "degraded" ? `${v.error}. ` : ""}Open positions may be missing. Retrying.` }
          : { text: `No ${NAME[venue]} positions.` }
      }
      onRetry={b.retryAll}
    >
      <PositionsTable rows={rows} onAddCollateral={b.addCollateral} onReduce={b.reduce} canAdd={b.canAdd} onAlert={b.onRowAlert} showWallet={!b.only} highlightId={b.highlight} derisk={b.derisk} />
    </Card>
  );
}

export const JupiterPositionsCard = (slot: CardSlot) => <PositionsCard venue="jupiter" slot={slot} />;
export const PhoenixPositionsCard = (slot: CardSlot) => <PositionsCard venue="phoenix" slot={slot} />;
export const GmtradePositionsCard = (slot: CardSlot) => <PositionsCard venue="gmtrade" slot={slot} />;
export const HyperliquidPositionsCard = (slot: CardSlot) => <PositionsCard venue="hyperliquid" slot={slot} />;

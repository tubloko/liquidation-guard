"use client";
// Market cards: the liquidation map (SOL / BTC / ETH, expands to the full map route) and the SOL move card
// (open interest liquidated by a 5% and a 10% move, down and up).
import { TLink } from "@/components/ui/RouteTransition";
import { useState } from "react";
import Card, { type CardState } from "@/components/card/Card";
import { frame, type CardSlot } from "@/components/card/meta";
import { useBoard } from "@/components/board/context";
import LiquidationHistogram from "@/components/map/LiquidationHistogram";
import { Expand } from "@/components/ui/icons";
import { MoveBody } from "./bodies";
import { usePolling } from "@/lib/hooks/usePolling";
import { fetchMarketMap } from "@/lib/data/fetchMap";
import { mapFreshness } from "@/lib/data/freshness";
import { liquidatedWithin } from "@/lib/data/queries";
import type { MarketMap } from "@/lib/data/mapSchema";
import type { MarketSymbol } from "@/lib/jupiter/constants";
import { fmtAge, fmtUsd } from "@/lib/format";

const SYMBOLS: MarketSymbol[] = ["SOL", "BTC", "ETH"];

/** A market map for a card: the cockpit's copy when it has one, else this card's own poll. Expired snapshots are not used. */
export function useMarketMap(symbol: MarketSymbol): { map: MarketMap | null; mark: number | null; state: CardState; ageMs: number | null; error?: string; refresh: () => void } {
  const b = useBoard();
  const shared = b.maps[symbol];
  const own = usePolling(shared ? null : `map:${symbol}`, (s) => fetchMarketMap(symbol, s), 120_000);
  const raw = shared ?? own.data ?? null;
  const f = mapFreshness(raw?.generatedAt, Date.now());
  const map = raw && (f.level === "fresh" || f.level === "stale") ? raw : null;
  const mark = map ? b.marks[symbol] ?? map.mark : null;
  const error = raw && !map ? "snapshot too old" : own.error ?? b.mapsError;
  const state: CardState = map ? (f.level === "stale" ? "stale" : "live") : error && !own.loading ? "error" : "loading";
  return { map, mark, state, ageMs: f.ageMs, error, refresh: own.refresh };
}

export function MapCard(slot: CardSlot) {
  const [symbol, setSymbol] = useState<MarketSymbol>("SOL");
  const m = useMarketMap(symbol);
  return (
    <Card
      {...frame("map", slot)}
      venue={`Jupiter Perps · ${symbol}`}
      state={m.state}
      staleFor={m.ageMs !== null ? fmtAge(m.ageMs) : undefined}
      age={m.ageMs !== null ? <span className="num">{fmtAge(m.ageMs)}</span> : undefined}
      message={{ title: `Map unavailable${m.error ? `: ${m.error}` : ""}`, text: "Wallet numbers are not affected." }}
      onRetry={m.refresh}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="seg" role="tablist" aria-label="Market">
          {SYMBOLS.map((s) => (
            <button key={s} role="tab" aria-selected={s === symbol} onClick={() => setSymbol(s)}>
              {s}
            </button>
          ))}
        </div>
        <TLink href={`/map/${symbol}`} className="btn btn-sm">
          <Expand size={13} /> Full map
        </TLink>
      </div>
      {m.map && m.mark !== null && (
        <div className="well">
          <LiquidationHistogram key={symbol} map={m.map} mark={m.mark} windowPct={0.25} height={slot.size === "l" ? 280 : 210} compact />
        </div>
      )}
    </Card>
  );
}

/** One card for both moves (copy review 2026-12-08): 5% and 10% side by side, longs down and shorts up in each. */
export function MoveCard(slot: CardSlot) {
  const m = useMarketMap("SOL");
  const ok = m.map && m.mark !== null;
  return (
    <Card {...frame("move", slot)} state={m.state} staleFor={m.ageMs !== null ? fmtAge(m.ageMs) : undefined} message={{ title: "Map unavailable", text: "Retrying." }} onRetry={m.refresh}>
      {ok && (
        <div className="grid grid-cols-2 gap-3" data-testid="moves">
          {([5, 10] as const).map((pct) => (
            <MoveBody key={pct} w={liquidatedWithin(m.map!, m.mark!, pct / 100)} pct={pct} title={`${pct}%`} />
          ))}
        </div>
      )}
    </Card>
  );
}

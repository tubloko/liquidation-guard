"use client";
// Market cards: the liquidation map (SOL / BTC / ETH, expands to the full map route) and the 5% / 10% move cards
// (real open interest liquidated by that move, down and up).
import Link from "next/link";
import { useState } from "react";
import Card, { type CardState } from "@/components/card/Card";
import { frame, type CardSlot } from "@/components/card/meta";
import { useBoard } from "@/components/board/context";
import LiquidationHistogram from "@/components/map/LiquidationHistogram";
import Odometer from "@/components/ui/Odometer";
import { ArrowDown, ArrowUp, Expand } from "@/components/ui/icons";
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
  const error = raw && !map ? "the snapshot is too old to compare with the live price" : own.error ?? b.mapsError;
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
      message={{ title: "Map snapshot unavailable", text: `The ${symbol} map could not be used (${m.error ?? "unknown"}). It retries on its own; wallet numbers are not affected.` }}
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
        <Link href={`/map/${symbol}`} className="btn btn-sm">
          <Expand size={13} /> Open full map
        </Link>
      </div>
      {m.map && m.mark !== null && (
        <div className="well">
          <LiquidationHistogram key={symbol} map={m.map} mark={m.mark} windowPct={0.25} height={slot.size === "l" ? 280 : 210} compact />
        </div>
      )}
    </Card>
  );
}

function MoveCard({ pct, slot }: { pct: 5 | 10; slot: CardSlot }) {
  const m = useMarketMap("SOL");
  const w = m.map && m.mark !== null ? liquidatedWithin(m.map, m.mark, pct / 100) : null;
  return (
    <Card
      {...frame(pct === 5 ? "move5" : "move10", slot)}
      state={m.state}
      staleFor={m.ageMs !== null ? fmtAge(m.ageMs) : undefined}
      message={{ title: "Map snapshot unavailable", text: "It retries on its own." }}
      onRetry={m.refresh}
    >
      {w && (
        <div className="movelist" data-testid={`move-${pct}`}>
          <div className="flex items-center gap-1.5">
            <ArrowDown size={15} className="shrink-0 text-long" />
            <span className="v num">
              <Odometer text={fmtUsd(w.long.usd, { compact: true })} />
            </span>
          </div>
          <span className="s num">
            {w.long.n.toLocaleString("en-US")} longs liquidated by −{pct}%
          </span>
          <div className="mt-1 flex items-center gap-1.5">
            <ArrowUp size={15} className="shrink-0 text-short" />
            <span className="v num">
              <Odometer text={fmtUsd(w.short.usd, { compact: true })} />
            </span>
          </div>
          <span className="s num">
            {w.short.n.toLocaleString("en-US")} shorts liquidated by +{pct}%
          </span>
        </div>
      )}
    </Card>
  );
}

export const Move5Card = (slot: CardSlot) => <MoveCard pct={5} slot={slot} />;
export const Move10Card = (slot: CardSlot) => <MoveCard pct={10} slot={slot} />;

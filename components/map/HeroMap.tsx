"use client";
// Home hero: the live market liquidation map (real snapshot + live mark), with a market switch.
import { TLink } from "@/components/ui/RouteTransition";
import { useState } from "react";
import { usePolling, type PollState } from "@/lib/hooks/usePolling";
import type { MarketMap } from "@/lib/data/mapSchema";
import { fetchMarketMap } from "@/lib/data/fetchMap";
import { liquidatedWithin } from "@/lib/data/queries";
import { useLiveMark } from "@/lib/hooks/useLiveMarks";
import type { MarketSymbol } from "@/lib/jupiter/constants";
import { fmtAge, fmtPrice, fmtUsd } from "@/lib/format";
import { ArrowDown, ArrowRight, ArrowUp } from "@/components/ui/icons";
import LiquidationHistogram from "./LiquidationHistogram";

const SYMBOLS: MarketSymbol[] = ["SOL", "BTC", "ETH"];

/** `sol`: the SOL snapshot the landing already polls (shared with the scroll story), so SOL is not fetched twice. */
export default function HeroMap({ sol }: { sol?: PollState<MarketMap> }) {
  const [symbol, setSymbol] = useState<MarketSymbol>("SOL");
  const own = usePolling(sol && symbol === "SOL" ? null : `map:${symbol}`, (s) => fetchMarketMap(symbol, s), 120_000);
  const map = sol && symbol === "SOL" ? sol : own;
  const live = useLiveMark(symbol, 10_000);
  const m = map.data;
  const mark = live.data ?? m?.mark ?? null;
  const w = m && mark !== null ? liquidatedWithin(m, mark, 0.1) : null;
  const age = m ? Date.now() - Date.parse(m.generatedAt) : null;

  return (
    <div className="card vt-map relative overflow-hidden p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="eyebrow flex items-center gap-2">
            <span className="live-dot" data-live={!!m} /> Live liquidation map
          </p>
          {/* Same line and width before and after the snapshot arrives (the count sits in a fixed-width slot): a line
              that grew on load was measured as the page's largest contentful paint, seconds after first paint. */}
          <p className="mt-1 text-sm text-muted">
            <span className="num inline-block min-w-[3.2em] font-medium text-ink">{m ? (m.totals.long.n + m.totals.short.n).toLocaleString("en-US") : "…"}</span> open {symbol} positions on
            Jupiter Perps
          </p>
        </div>
        <div className="seg" role="tablist" aria-label="Market">
          {SYMBOLS.map((s) => (
            <button key={s} role="tab" aria-selected={s === symbol} onClick={() => setSymbol(s)}>
              {s}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-2">
        <div className="tile p-3">
          <div className="flex items-center gap-1.5 text-xs text-muted">
            <ArrowDown size={13} className="text-long" /> A −10% move liquidates
          </div>
          <div className="num mt-1 text-xl font-semibold tracking-tight sm:text-2xl">
            {w ? fmtUsd(w.long.usd, { compact: true }) : <span className="skeleton">$00.0M</span>}
          </div>
          <div className="num text-xs text-faint">{w ? `${w.long.n.toLocaleString("en-US")} longs` : " "}</div>
        </div>
        <div className="tile p-3">
          <div className="flex items-center gap-1.5 text-xs text-muted">
            <ArrowUp size={13} className="text-short" /> A +10% move liquidates
          </div>
          <div className="num mt-1 text-xl font-semibold tracking-tight sm:text-2xl">
            {w ? fmtUsd(w.short.usd, { compact: true }) : <span className="skeleton">$00.0M</span>}
          </div>
          <div className="num text-xs text-faint">{w ? `${w.short.n.toLocaleString("en-US")} shorts` : " "}</div>
        </div>
      </div>

      <div className="mt-4" style={{ minHeight: 250 }}>
        {m && mark !== null ? (
          <LiquidationHistogram key={symbol} map={m} mark={mark} windowPct={0.25} height={220} compact />
        ) : map.error && !map.loading ? (
          <div className="grid h-[220px] place-items-center rounded-lg border border-dashed border-line-strong text-center text-sm text-muted">
            <div>
              <p className="font-medium text-ink">The map snapshot is not reachable right now.</p>
              <p className="mt-1">It retries on its own. Wallet lookups still work.</p>
            </div>
          </div>
        ) : (
          <div className="skeleton h-[220px] w-full" aria-label="Loading the liquidation map" />
        )}
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3 text-xs text-muted">
        <span className="num">
          {m && mark !== null ? (
            <>
              mark {fmtPrice(mark)} · snapshot {age !== null ? fmtAge(age) : "?"} old
            </>
          ) : (
            "rebuilt from chain every 10 minutes"
          )}
        </span>
        <TLink href={`/map/${symbol}`} className="btn btn-ghost btn-sm -mr-2 text-accent">
          Open the full map <ArrowRight size={13} />
        </TLink>
      </div>
    </div>
  );
}

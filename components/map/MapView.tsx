"use client";
import Link from "next/link";
import { useState } from "react";
import { usePolling } from "@/lib/hooks/usePolling";
import { fetchMarketMap } from "@/lib/data/fetchMap";
import { liquidatedWithin } from "@/lib/data/queries";
import { fetchMark } from "@/lib/jupiter/prices";
import type { MarketSymbol } from "@/lib/jupiter/constants";
import { fmtAge, fmtPrice, fmtUsd } from "@/lib/format";
import LiquidationHistogram from "./LiquidationHistogram";

const SYMBOLS: MarketSymbol[] = ["SOL", "BTC", "ETH"];
const WINDOWS = [0.1, 0.25, 0.5];
const STALE_MS = 30 * 60_000;

export default function MapView({ symbol }: { symbol: MarketSymbol }) {
  const map = usePolling(`map:${symbol}`, (s) => fetchMarketMap(symbol, s), 120_000);
  const live = usePolling(`mark:${symbol}`, (s) => fetchMark(symbol, s), 5_000);
  const [win, setWin] = useState(0.25);
  const m = map.data;
  const mark = live.data ?? m?.mark ?? null;
  const age = m ? Date.now() - Date.parse(m.generatedAt) : null;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">Jupiter Perps liquidation map</h1>
        <nav className="flex gap-2 text-sm" aria-label="Market">
          {SYMBOLS.map((s) => (
            <Link
              key={s}
              href={`/map/${s}`}
              aria-current={s === symbol ? "page" : undefined}
              className={`rounded border px-3 py-1 ${s === symbol ? "border-[var(--accent)] text-[var(--accent)]" : "border-[var(--border)] hover:bg-[var(--surface)]"}`}
            >
              {s}
            </Link>
          ))}
        </nav>
      </div>

      {!m && map.loading && <p className="text-sm text-[var(--muted)]">Loading snapshot…</p>}
      {!m && map.error && <p className="text-sm text-[var(--liquidated)]">Snapshot unavailable: {map.error}</p>}

      {m && mark !== null && (
        <>
          <p className="text-sm text-[var(--muted)]" data-state={age !== null && age > STALE_MS ? "stale" : undefined}>
            {m.totals.long.n + m.totals.short.n} open {symbol} positions decoded from chain · snapshot {age !== null ? fmtAge(age) : "?"} old
            {m.origin === "bundled" ? " (bundled copy)" : ""} · live mark {fmtPrice(mark)}
            {live.error && !live.data ? " (live price unavailable: snapshot mark shown)" : ""}
            {age !== null && age > STALE_MS && <span className="ml-1 text-[var(--risk)]">— older than 30 min</span>}
          </p>

          <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label="Longs" value={`${fmtUsd(m.totals.long.usd, { compact: true })}`} sub={`${m.totals.long.n} positions`} />
            <Stat label="Shorts" value={`${fmtUsd(m.totals.short.usd, { compact: true })}`} sub={`${m.totals.short.n} positions`} />
            {[0.05, 0.1].map((p) => {
              const w = liquidatedWithin(m, mark, p);
              return (
                <Stat
                  key={p}
                  label={`Liquidated by a ${p * 100}% move`}
                  value={`↓ ${fmtUsd(w.long.usd, { compact: true })} · ↑ ${fmtUsd(w.short.usd, { compact: true })}`}
                  sub={`${w.long.n} longs if −${p * 100}% · ${w.short.n} shorts if +${p * 100}%`}
                />
              );
            })}
          </section>

          <div className="flex items-center gap-2 text-sm">
            <span className="text-[var(--muted)]">Window</span>
            {WINDOWS.map((w) => (
              <button
                key={w}
                onClick={() => setWin(w)}
                aria-pressed={win === w}
                className={`rounded border px-2 py-0.5 ${win === w ? "border-[var(--accent)] text-[var(--accent)]" : "border-[var(--border)]"}`}
              >
                ±{w * 100}%
              </button>
            ))}
          </div>

          <LiquidationHistogram map={m} mark={mark} windowPct={win} />

          <p className="text-xs text-[var(--muted)]">
            Each bar sums the size of open positions whose exact liquidation price falls in that {fmtPrice(m.step)} bucket. Only
            aggregated buckets are published: no wallet or position addresses. Liquidation prices are computed with the same
            code as the wallet cockpit at snapshot time; borrow fees keep accruing, so prices drift slowly toward the mark.
            {(m.overflow.below.longN + m.overflow.above.shortN > 0) &&
              ` ${m.overflow.below.longN + m.overflow.above.shortN} positions liquidate more than 50% away and are not drawn.`}
          </p>
        </>
      )}
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded border border-[var(--border)] bg-[var(--surface)] p-3">
      <div className="text-xs text-[var(--muted)]">{label}</div>
      <div className="num text-base font-semibold">{value}</div>
      {sub && <div className="num text-xs text-[var(--muted)]">{sub}</div>}
    </div>
  );
}

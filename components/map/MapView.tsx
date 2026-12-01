"use client";
import Link from "next/link";
import { useMemo, useState } from "react";
import { usePolling } from "@/lib/hooks/usePolling";
import { fetchMarketMap } from "@/lib/data/fetchMap";
import { liquidatedWithin } from "@/lib/data/queries";
import { fetchMark } from "@/lib/jupiter/prices";
import type { MarketSymbol } from "@/lib/jupiter/constants";
import type { MarketMap } from "@/lib/data/mapSchema";
import { fmtAge, fmtPrice, fmtUsd } from "@/lib/format";
import { Alert, ArrowDown, ArrowUp, Reset } from "@/components/ui/icons";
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
  const stale = age !== null && age > STALE_MS;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="eyebrow">Jupiter Perps · {symbol}</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">Liquidation map</h1>
        </div>
        <nav className="seg" aria-label="Market">
          {SYMBOLS.map((s) => (
            <Link key={s} href={`/map/${s}`} aria-current={s === symbol ? "page" : undefined}>
              {s}
            </Link>
          ))}
        </nav>
      </div>

      {!m && map.loading && <MapSkeleton />}
      {!m && !map.loading && map.error && (
        <div role="alert" className="card flex flex-col items-start gap-3 p-6">
          <span className="badge" data-level="danger">
            <Alert size={13} /> Snapshot unavailable
          </span>
          <p className="text-sm text-muted">
            The {symbol} map could not be loaded ({map.error}). The collector is scheduled every 10 minutes (GitHub may run it late); this page retries on its
            own.
          </p>
          <button className="btn" onClick={() => map.refresh()}>
            <Reset size={14} /> Try again
          </button>
        </div>
      )}

      {m && mark !== null && (
        <>
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted" data-state={stale ? "stale" : undefined}>
            <span className="flex items-center gap-2">
              <span className="live-dot" data-level={stale ? "watch" : "safe"} data-live={!stale} />
              <span>
                <span className="num font-medium text-ink">{(m.totals.long.n + m.totals.short.n).toLocaleString("en-US")}</span> open positions decoded
                from chain
              </span>
            </span>
            <span className="num">
              snapshot {age !== null ? fmtAge(age) : "?"} old{m.origin === "bundled" ? " (bundled copy)" : ""}
            </span>
            {stale && (
              <span className="badge" data-level="watch">
                <Alert size={13} /> older than 30 min
              </span>
            )}
            {live.error && !live.data && <span>live price unavailable: snapshot mark shown</span>}
          </p>

          <section className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Totals">
            <Stat label="Live mark" value={fmtPrice(mark)} sub={live.data ? "updates every 5 s" : "snapshot mark"} />
            <Stat
              label="Open interest"
              value={fmtUsd(m.totals.long.usd + m.totals.short.usd, { compact: true })}
              sub={
                <>
                  <span className="text-long">{fmtUsd(m.totals.long.usd, { compact: true })}</span> long ·{" "}
                  <span className="text-short">{fmtUsd(m.totals.short.usd, { compact: true })}</span> short
                </>
              }
            />
            {[0.05, 0.1].map((p) => {
              const w = liquidatedWithin(m, mark, p);
              return (
                <div key={p} className="tile p-3 sm:p-4">
                  <div className="text-xs text-muted">Liquidated by a {p * 100}% move</div>
                  <div className="num mt-1.5 flex flex-col gap-0.5 text-[15px] font-semibold sm:text-lg">
                    <span className="flex items-center gap-1.5">
                      <ArrowDown size={14} className="text-long" /> {fmtUsd(w.long.usd, { compact: true })}
                      <span className="text-xs font-normal text-faint">{w.long.n} longs</span>
                    </span>
                    <span className="flex items-center gap-1.5">
                      <ArrowUp size={14} className="text-short" /> {fmtUsd(w.short.usd, { compact: true })}
                      <span className="text-xs font-normal text-faint">{w.short.n} shorts</span>
                    </span>
                  </div>
                </div>
              );
            })}
          </section>

          <section className="card p-3 sm:p-5">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">Position size by liquidation price</h2>
              <div className="seg" role="group" aria-label="Price window around the mark">
                {WINDOWS.map((w) => (
                  <button key={w} onClick={() => setWin(w)} aria-pressed={win === w} className="num">
                    ±{w * 100}%
                  </button>
                ))}
              </div>
            </div>
            <LiquidationHistogram map={m} mark={mark} windowPct={win} height={360} />
          </section>

          <Clusters map={m} mark={mark} />

          <p className="max-w-3xl text-xs leading-relaxed text-muted">
            Each bar sums the size of open positions whose exact liquidation price falls in that price bin (published buckets are {fmtPrice(m.step)}{" "}
            wide; narrow screens merge neighbours). Only aggregated buckets are published: no wallet or position addresses. Liquidation prices are
            computed with the same code as the wallet cockpit at snapshot time; borrow fees keep accruing, so prices drift slowly toward the mark.
            {m.overflow.below.longN + m.overflow.above.shortN > 0 &&
              ` ${m.overflow.below.longN + m.overflow.above.shortN} positions liquidate more than 50% away and are not drawn.`}
          </p>
        </>
      )}
    </div>
  );
}

/** The largest price buckets on each side: the table view of the chart. */
function Clusters({ map, mark }: { map: MarketMap; mark: number }) {
  const top = useMemo(() => {
    const rows = map.buckets.map(([i, lu, ln, su, sn]) => ({ p0: map.start + i * map.step, p1: map.start + (i + 1) * map.step, lu, ln, su, sn }));
    return {
      long: rows.filter((r) => r.lu > 0 && r.p1 <= mark).sort((a, b) => b.lu - a.lu).slice(0, 5).map((r) => ({ p0: r.p0, p1: r.p1, usd: r.lu, n: r.ln })),
      short: rows.filter((r) => r.su > 0 && r.p0 >= mark).sort((a, b) => b.su - a.su).slice(0, 5).map((r) => ({ p0: r.p0, p1: r.p1, usd: r.su, n: r.sn })),
    };
  }, [map, mark]);
  const side = (title: string, cls: string, rows: { p0: number; p1: number; usd: number; n: number }[]) => {
    const max = Math.max(1, ...rows.map((r) => r.usd));
    return (
      <div className="card p-4">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <i className={`h-2.5 w-2.5 rounded-sm ${cls}`} /> {title}
        </h3>
        {rows.length === 0 ? (
          <p className="mt-3 text-sm text-muted">None on this side of the mark.</p>
        ) : (
          <table className="mt-2 w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-faint">
                <th className="py-1 font-normal">Price bucket</th>
                <th className="py-1 text-right font-normal">From mark</th>
                <th className="py-1 text-right font-normal">Size</th>
                <th className="hidden py-1 text-right font-normal sm:table-cell">Positions</th>
              </tr>
            </thead>
            <tbody className="num">
              {rows.map((r) => (
                <tr key={r.p0} className="border-t border-line">
                  <td className="relative py-1.5">
                    <span className={`absolute inset-y-1 left-0 rounded-sm opacity-15 ${cls}`} style={{ width: `${(r.usd / max) * 100}%` }} aria-hidden />
                    <span className="relative pl-1.5">
                      {fmtPrice(r.p0)} – {fmtPrice(r.p1)}
                    </span>
                  </td>
                  <td className="py-1.5 text-right text-muted">{(((r.p0 + r.p1) / 2 / mark - 1) * 100).toFixed(1).replace("-", "−")}%</td>
                  <td className="py-1.5 text-right font-medium">{fmtUsd(r.usd, { compact: true })}</td>
                  <td className="hidden py-1.5 text-right text-muted sm:table-cell">{r.n}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    );
  };
  return (
    <section aria-label="Largest liquidation clusters" className="grid gap-3 md:grid-cols-2">
      {side("Largest long clusters below the mark", "bg-long", top.long)}
      {side("Largest short clusters above the mark", "bg-short", top.short)}
    </section>
  );
}

function MapSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true" aria-label="Loading the liquidation map">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="skeleton h-[84px]" />
        ))}
      </div>
      <div className="skeleton h-[420px]" />
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div className="tile p-3 sm:p-4">
      <div className="text-xs text-muted">{label}</div>
      <div className="num mt-1.5 text-lg font-semibold tracking-tight sm:text-2xl">{value}</div>
      {sub && <div className="num mt-0.5 text-xs text-faint">{sub}</div>}
    </div>
  );
}

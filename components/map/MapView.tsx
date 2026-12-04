"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { usePolling } from "@/lib/hooks/usePolling";
import { fetchLendingMap, fetchMarketMap, type Origin } from "@/lib/data/fetchMap";
import { liquidatedWithin } from "@/lib/data/queries";
import { lendingFreshness } from "@/lib/data/freshness";
import { LENDING_PROTOCOLS, oldestPartAt, PROTOCOL_LABEL, type LendingMap } from "@/lib/data/lendingSchema";
import { fetchMark } from "@/lib/jupiter/prices";
import type { MarketSymbol } from "@/lib/jupiter/constants";
import type { MarketMap } from "@/lib/data/mapSchema";
import { fmtAge, fmtPrice, fmtUsd } from "@/lib/format";
import { Alert, ArrowDown, ArrowUp, Reset } from "@/components/ui/icons";
import LiquidationHistogram, { type SeriesMode } from "./LiquidationHistogram";
import LendingBoundary from "./LendingBoundary";
import ProAlertsWaitlist from "@/components/waitlist/ProAlertsWaitlist";

const SYMBOLS: MarketSymbol[] = ["SOL", "BTC", "ETH"];
const WINDOWS = [0.1, 0.25, 0.5];
const STALE_MS = 30 * 60_000;
/** Markets with lending levels (scripts/lending-snapshot.ts). */
const LENDING_SYMBOLS: MarketSymbol[] = ["SOL"];
const SERIES: { id: SeriesMode; label: string }[] = [
  { id: "perps", label: "Perps" },
  { id: "lending", label: "Lending" },
  { id: "both", label: "Both" },
];

type WithOrigin<T> = T & { origin?: Origin };

export default function MapView({ symbol, waitlistEnabled = false }: { symbol: MarketSymbol; waitlistEnabled?: boolean }) {
  const map = usePolling(`map:${symbol}`, (s) => fetchMarketMap(symbol, s), 120_000);
  const live = usePolling(`mark:${symbol}`, (s) => fetchMark(symbol, s), 5_000);
  const lendingPoll = usePolling(LENDING_SYMBOLS.includes(symbol) ? `lending:${symbol}` : null, (s) => fetchLendingMap(symbol, s), 300_000);
  const [win, setWin] = useState(0.25);
  const [series, setSeries] = useState<SeriesMode>("perps");
  // The lending snapshot whose rendering threw (LendingBoundary): ignored until the next poll brings a new one.
  const [broken, setBroken] = useState<unknown>(null);
  // ?series=lending|both (shareable links, screenshots); the default view stays perps.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get("series");
    if (q === "lending" || q === "both") setSeries(q);
  }, []);
  const m = map.data;
  const mark = live.data ?? m?.mark ?? null;
  const lending = lendingPoll.data && lendingPoll.data !== broken ? lendingPoll.data : null;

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
        <MapBody
          symbol={symbol}
          map={m}
          mark={mark}
          liveOk={!!live.data}
          liveFailed={!!live.error && !live.data}
          lending={lending}
          series={series}
          onSeries={setSeries}
          win={win}
          onWin={setWin}
          onLendingError={() => setBroken(lendingPoll.data ?? null)}
          waitlistEnabled={waitlistEnabled}
          nowMs={Date.now()}
        />
      )}
    </div>
  );
}

export interface MapBodyProps {
  symbol: MarketSymbol;
  map: WithOrigin<MarketMap>;
  mark: number;
  liveOk: boolean;
  liveFailed?: boolean;
  /** Already deep-checked (lendingSchema.parseLendingMap); dropped here when expired. */
  lending: WithOrigin<LendingMap> | null;
  series: SeriesMode;
  onSeries?: (s: SeriesMode) => void;
  win: number;
  onWin?: (w: number) => void;
  /** Called when a lending element throws while rendering: the page then falls back to the perps map alone. */
  onLendingError?: () => void;
  waitlistEnabled?: boolean;
  nowMs: number;
}

/**
 * The loaded map (pure props; rendered on the server in tests). The perps view is the default and matches the map
 * without lending: lending tiles, the lending age and the lending notes appear only in the Lending / Both views, and
 * every lending element sits behind LendingBoundary, so a malformed or partial lending file can only remove lending.
 */
export function MapBody({ symbol, map: m, mark, liveOk, liveFailed, lending: raw, series, onSeries, win, onWin, onLendingError, waitlistEnabled = false, nowMs }: MapBodyProps) {
  const at = Date.parse(m.generatedAt);
  const age = Number.isFinite(at) ? Math.max(0, nowMs - at) : null;
  const stale = age !== null && age > STALE_MS;
  const lf = lendingFreshness(raw ? oldestPartAt(raw) : null, nowMs);
  const lending = raw && (lf.level === "fresh" || lf.level === "stale") ? raw : null;
  const mode: SeriesMode = lending ? series : "perps";
  const showLending = lending !== null && mode !== "perps";
  const perpsChart = <LiquidationHistogram map={m} mark={mark} windowPct={win} height={360} />;

  return (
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
        {liveFailed && <span>live price unavailable: snapshot mark shown</span>}
        {showLending && lf.ageMs !== null && (
          <LendingBoundary resetKey={lending} onError={onLendingError}>
            <span className="num">
              · lending levels {fmtAge(lf.ageMs)} old{lending.origin === "bundled" ? " (bundled copy)" : ""}
              {lf.level === "stale" && (
                <span className="badge ml-2" data-level="watch">
                  <Alert size={13} /> older than 4 h
                </span>
              )}
            </span>
          </LendingBoundary>
        )}
      </p>

      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Totals">
        <Stat label="Live mark" value={fmtPrice(mark)} sub={liveOk ? "updates every 5 s" : "snapshot mark"} />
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

      {showLending && (
        <LendingBoundary resetKey={lending} onError={onLendingError}>
          <LendingTiles lending={lending} mark={mark} ageMs={lf.ageMs} />
        </LendingBoundary>
      )}

      <section className="card p-3 sm:p-5">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">
            {mode === "perps" ? "Position size by liquidation price" : mode === "lending" ? "Lending debt by liquidation price" : "Perps positions and lending debt by liquidation price"}
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            {lending && (
              <div className="seg" role="group" aria-label="Series">
                {SERIES.map((x) => (
                  <button key={x.id} onClick={() => onSeries?.(x.id)} aria-pressed={mode === x.id}>
                    {x.label}
                  </button>
                ))}
              </div>
            )}
            <div className="seg" role="group" aria-label="Price window around the mark">
              {WINDOWS.map((w) => (
                <button key={w} onClick={() => onWin?.(w)} aria-pressed={win === w} className="num">
                  ±{w * 100}%
                </button>
              ))}
            </div>
          </div>
        </div>
        {showLending ? (
          <LendingBoundary resetKey={lending} onError={onLendingError} fallback={perpsChart}>
            <LiquidationHistogram map={m} mark={mark} windowPct={win} height={360} lending={lending} mode={mode} />
          </LendingBoundary>
        ) : (
          perpsChart
        )}
      </section>

      <Clusters map={m} mark={mark} />

      <p className="max-w-3xl text-xs leading-relaxed text-muted">
        Each bar sums the size of open positions whose exact liquidation price falls in that price bin (published buckets are {fmtPrice(m.step)}{" "}
        wide; narrow screens merge neighbours). Only aggregated buckets are published: no wallet or position addresses. Liquidation prices are
        computed with the same code as the wallet cockpit at snapshot time; borrow fees keep accruing, so prices drift slowly toward the mark.
        {m.overflow.below.longN + m.overflow.above.shortN > 0 &&
          ` ${m.overflow.below.longN + m.overflow.above.shortN} positions liquidate more than 50% away and are not drawn.`}
      </p>
      {showLending && (
        <LendingBoundary resetKey={lending} onError={onLendingError}>
          <LendingNotes lending={lending} nowMs={nowMs} />
        </LendingBoundary>
      )}
      <ProAlertsWaitlist enabled={waitlistEnabled} page={`/map/${symbol}`} />
      <p className="text-xs text-faint">
        Live mark: Powered by Jupiter (perps-api.jup.ag). Perps positions and lending levels are decoded from Solana accounts by this site.
      </p>
    </>
  );
}

/** "Lending debt liquidated by a 5% / 10% move": the lending counterpart of the perps tiles, against the live mark. */
function LendingTiles({ lending, mark, ageMs }: { lending: LendingMap; mark: number; ageMs: number | null }) {
  const parts = LENDING_PROTOCOLS.filter((p) => lending.protocols[p]);
  return (
    <section className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Lending liquidation levels">
      {[0.05, 0.1].map((p) => {
        const w = liquidatedWithin(lending, mark, p);
        return (
          <div key={p} className="tile p-3 sm:p-4">
            <div className="text-xs text-muted">Lending debt liquidated by a {p * 100}% move</div>
            <div className="num mt-1.5 flex flex-col gap-0.5 text-[15px] font-semibold sm:text-lg">
              <span className="flex items-center gap-1.5">
                <ArrowDown size={14} className="text-lend-down" /> {fmtUsd(w.long.usd, { compact: true })}
                <span className="text-xs font-normal text-faint">{w.long.n} borrowers</span>
              </span>
              <span className="flex items-center gap-1.5">
                <ArrowUp size={14} className="text-lend-up" /> {fmtUsd(w.short.usd, { compact: true })}
                <span className="text-xs font-normal text-faint">{w.short.n} borrowers</span>
              </span>
            </div>
          </div>
        );
      })}
      <div className="tile p-3 sm:p-4">
        <div className="text-xs text-muted">Lending debt with a SOL liquidation price</div>
        <div className="num mt-1.5 text-lg font-semibold tracking-tight sm:text-2xl">{fmtUsd(lending.totals.long.usd + lending.totals.short.usd, { compact: true })}</div>
        <div className="num mt-0.5 text-xs text-faint">
          <span className="text-lend-down">{fmtUsd(lending.totals.long.usd, { compact: true })}</span> if SOL falls ·{" "}
          <span className="text-lend-up">{fmtUsd(lending.totals.short.usd, { compact: true })}</span> if it rises
        </div>
      </div>
      <div className="tile p-3 sm:p-4">
        <div className="text-xs text-muted">Lending snapshot</div>
        <div className="num mt-1.5 text-lg font-semibold tracking-tight sm:text-2xl">{ageMs !== null ? `${fmtAge(ageMs)} old` : "—"}</div>
        <div className="mt-0.5 text-xs text-faint">{parts.map((p) => PROTOCOL_LABEL[p].replace(" (main market)", "")).join(" · ")}</div>
      </div>
    </section>
  );
}

function LendingNotes({ lending, nowMs }: { lending: LendingMap; nowMs: number }) {
  const rows = LENDING_PROTOCOLS.map((p) => ({ p, part: lending.protocols[p] }));
  const present = rows.flatMap((r) => (r.part ? [r.part] : []));
  const partly = present.reduce((a, p) => ({ usd: a.usd + (p.partlySol?.usd ?? 0), n: a.n + (p.partlySol?.n ?? 0) }), { usd: 0, n: 0 });
  const unresolved = present.reduce((a, p) => a + p.unresolved, 0);
  return (
    <details className="card p-4 text-xs leading-relaxed text-muted">
      <summary className="cursor-pointer text-sm font-semibold text-ink">How the lending levels are computed</summary>
      <p className="mt-2 max-w-3xl">
        Every borrower with debt in Kamino&apos;s main market, marginfi&apos;s main group and Jupiter Lend vaults is decoded from chain with each
        protocol&apos;s own liquidation rule (Kamino: liquidation threshold and borrow factor, incl. elevation groups; marginfi: maintenance
        weights, oracle confidence and e-mode; Jupiter Lend: the vault&apos;s liquidation threshold on the position&apos;s tick). A SOL move moves SOL
        and SOL liquid-staking tokens together and holds every other asset at its price; the bar is the borrower&apos;s whole debt at the SOL
        price where it becomes liquidatable. Borrowers that no SOL price alone liquidates (e.g. LST/SOL loops, or debt covered by stable
        collateral) are not drawn. Borrowers with less than {fmtUsd(lending.minDebtUsd)} of debt are skipped. Only sums per price bucket
        are published: no wallet, obligation or position address. Levels are prices, so they stay valid as the mark moves; they change
        when borrowers repay, add collateral or borrow more, and as interest accrues. Faded bars are levels the live mark has already passed
        since the snapshot.
      </p>
      <p className="mt-2 max-w-3xl">
        Not drawn either: {partly.n.toLocaleString("en-US")} borrowers ({fmtUsd(partly.usd, { compact: true })} of debt) with a JLP leg, whose
        price only partly follows SOL (JLP holds SOL next to BTC, ETH and stables; this model does not split it), and{" "}
        {unresolved.toLocaleString("en-US")} borrowers that could not be priced or sit in an already liquidated tick.
      </p>
      <table className="mt-3 w-full max-w-3xl text-left">
        <thead>
          <tr className="text-faint">
            <th className="py-1 font-normal">Protocol</th>
            <th className="py-1 text-right font-normal">If SOL falls</th>
            <th className="py-1 text-right font-normal">If SOL rises</th>
            <th className="hidden py-1 text-right font-normal sm:table-cell">No SOL trigger</th>
            <th className="hidden py-1 text-right font-normal sm:table-cell">Past threshold now</th>
            <th className="hidden py-1 text-right font-normal sm:table-cell">JLP leg</th>
            <th className="py-1 text-right font-normal">Read</th>
          </tr>
        </thead>
        <tbody className="num">
          {rows.map(({ p, part }) => (
            <tr key={p} className="border-t border-line">
              <td className="py-1.5 text-ink">{PROTOCOL_LABEL[p]}</td>
              {part ? (
                <>
                  <td className="py-1.5 text-right">{fmtUsd(part.totals.long.usd, { compact: true })}</td>
                  <td className="py-1.5 text-right">{fmtUsd(part.totals.short.usd, { compact: true })}</td>
                  <td className="hidden py-1.5 text-right sm:table-cell">{fmtUsd(part.noSolTrigger.usd, { compact: true })}</td>
                  <td className="hidden py-1.5 text-right sm:table-cell">{fmtUsd(part.liquidatableNow.usd, { compact: true })}</td>
                  <td className="hidden py-1.5 text-right sm:table-cell">{part.partlySol ? fmtUsd(part.partlySol.usd, { compact: true }) : "—"}</td>
                  <td className="py-1.5 text-right text-faint">
                    {fmtAge(Math.max(0, nowMs - Date.parse(part.generatedAt)))} ago{part.error ? ` (kept: ${part.error.replace("_", " ")})` : ""}
                  </td>
                </>
              ) : (
                <td className="py-1.5 text-right text-faint" colSpan={6}>
                  unavailable
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </details>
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

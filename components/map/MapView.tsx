"use client";
import { TLink } from "@/components/ui/RouteTransition";
import { useEffect, useMemo, useState } from "react";
import { usePolling } from "@/lib/hooks/usePolling";
import { fetchLendingMap, fetchMarketMap, type Origin } from "@/lib/data/fetchMap";
import { liquidatedWithin } from "@/lib/data/queries";
import { lendingFreshness } from "@/lib/data/freshness";
import { LENDING_PROTOCOLS, oldestPartAt, PROTOCOL_LABEL, type LendingMap } from "@/lib/data/lendingSchema";
import { useLiveMark } from "@/lib/hooks/useLiveMarks";
import type { MarketSymbol } from "@/lib/jupiter/constants";
import type { MarketMap } from "@/lib/data/mapSchema";
import { fmtAge, fmtPrice, fmtUsd } from "@/lib/format";
import type { ReactNode } from "react";
import { Alert, ArrowDown, ArrowUp, Bank, Reset } from "@/components/ui/icons";
import InfoPopover, { WarnLine } from "@/components/ui/InfoPopover";
import { MoveBody } from "@/components/cards/bodies";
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
  const live = useLiveMark(symbol);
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
    <div className="flex flex-col gap-4">
      <div className="pagehead justify-between">
        <div>
          <p className="eyebrow">Jupiter Perps · {symbol}</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">Liquidation map</h1>
        </div>
        <nav className="seg" aria-label="Market">
          {SYMBOLS.map((s) => (
            <TLink key={s} href={`/map/${s}`} aria-current={s === symbol ? "page" : undefined}>
              {s}
            </TLink>
          ))}
        </nav>
      </div>

      {!m && map.loading && <MapSkeleton />}
      {!m && !map.loading && map.error && (
        <div role="alert" className="card flex flex-col items-start gap-3 p-6">
          <WarnLine>Map unavailable ({map.error}). Retrying.</WarnLine>
          <button className="btn" onClick={() => map.refresh()}>
            <Reset size={14} /> Retry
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
 * Copy review 2026-12-08: a plain stat strip instead of four cards, the chart card has no header of its own (the
 * chart title is its header), method prose lives on /method (info popovers link there).
 */
export function MapBody({ symbol, map: m, mark, liveOk, liveFailed, lending: raw, series, onSeries, win, onWin, onLendingError, waitlistEnabled = false, nowMs }: MapBodyProps) {
  const at = Date.parse(m.generatedAt);
  const age = Number.isFinite(at) ? Math.max(0, nowMs - at) : null;
  const stale = age !== null && age > STALE_MS;
  const lf = lendingFreshness(raw ? oldestPartAt(raw) : null, nowMs);
  const lending = raw && (lf.level === "fresh" || lf.level === "stale") ? raw : null;
  const mode: SeriesMode = lending ? series : "perps";
  const showLending = lending !== null && mode !== "perps";
  // keyed by the window so the grow wave replays when it changes (M14)
  const perpsChart = <LiquidationHistogram key={`perps:${win}`} map={m} mark={mark} windowPct={win} height={360} />;
  const notDrawn = m.overflow.below.longN + m.overflow.above.shortN;

  return (
    <>
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted" data-state={stale ? "stale" : undefined}>
        <span className="flex items-center gap-2">
          <span className="live-dot" data-level={stale ? "watch" : "safe"} data-live={!stale} />
          <span>
            <span className="num font-medium text-ink">{(m.totals.long.n + m.totals.short.n).toLocaleString("en-US")}</span> positions
          </span>
        </span>
        <span className="num">· {age !== null ? fmtAge(age) : "?"} old</span>
        {stale && (
          <span className="badge" data-level="watch">
            <Alert size={13} /> older than 30 min
          </span>
        )}
        {liveFailed && <span>live price unavailable: snapshot mark shown</span>}
        {showLending && lf.ageMs !== null && (
          <LendingBoundary resetKey={lending} onError={onLendingError}>
            <span className="num">
              · lending {fmtAge(lf.ageMs)} old
              {lf.level === "stale" && (
                <span className="badge ml-2" data-level="watch">
                  <Alert size={13} /> older than 4 h
                </span>
              )}
            </span>
          </LendingBoundary>
        )}
      </p>

      <section className="grid grid-cols-2 gap-2 lg:grid-cols-4" aria-label={`${symbol} market numbers`} data-testid="map-stats">
        <div className="tile min-w-0 p-3 sm:p-4">
          <h2 className="text-[13px] font-normal text-muted">Live mark</h2>
          <div className="num mt-1 text-[20px] font-semibold leading-tight tracking-tight">{fmtPrice(mark)}</div>
          {!liveOk && <div className="mt-0.5 text-[13px] text-muted">Snapshot mark: live price unavailable.</div>}
          <div className="mt-0.5 text-[13px] text-muted">Powered by Jupiter</div>
        </div>
        <div className="tile min-w-0 p-3 sm:p-4">
          <h2 className="text-[13px] font-normal text-muted">Open interest</h2>
          <div className="num mt-1 text-[20px] font-semibold leading-tight tracking-tight">{fmtUsd(m.totals.long.usd + m.totals.short.usd, { compact: true })}</div>
          <div className="num mt-0.5 text-[13px] text-muted">
            {fmtUsd(m.totals.long.usd, { compact: true })} long · {fmtUsd(m.totals.short.usd, { compact: true })} short
          </div>
        </div>
        {([5, 10] as const).map((p) => (
          <div key={p} className="tile min-w-0 p-3 sm:p-4">
            <h2 className="mb-1 text-[13px] font-normal text-muted">{p}% move</h2>
            <MoveBody w={liquidatedWithin(m, mark, p / 100)} pct={p} />
          </div>
        ))}
      </section>

      <div className="board" role="region" aria-label={`${symbol} liquidation map cards`}>
        <article className="wcard" data-card="map" data-size="l" data-state={stale ? "stale" : "live"} aria-labelledby="map-chart-title" style={{ viewTransitionName: "c-map" }}>
          <div className="wcard-b pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1">
                <h2 id="map-chart-title" className="text-[15px] font-semibold">
                  {mode === "perps" ? "Position size by liquidation price" : mode === "lending" ? "Lending debt by liquidation price" : "Perps positions and lending debt by liquidation price"}
                </h2>
                <InfoPopover label="the liquidation map" anchor="map">
                  Every open position decoded from chain. Aggregates only: no wallet or position addresses.
                </InfoPopover>
              </div>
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
            <div className="well">
              {showLending ? (
                <LendingBoundary resetKey={lending} onError={onLendingError} fallback={perpsChart}>
                  <LiquidationHistogram key={`${mode}:${win}`} map={m} mark={mark} windowPct={win} height={360} lending={lending} mode={mode} />
                </LendingBoundary>
              ) : (
                perpsChart
              )}
            </div>
            <p className="text-[13px] text-muted" data-testid="map-coverage">
              {notDrawn > 0 && (
                <>
                  <span className="num">{notDrawn.toLocaleString("en-US")}</span> positions beyond ±50% are not drawn.{" "}
                </>
              )}
              <TLink href="/method#map" className="underline underline-offset-2">
                How this is computed
              </TLink>
            </p>
            {showLending && (
              <LendingBoundary resetKey={lending} onError={onLendingError}>
                <LendingNotDrawn lending={lending} />
              </LendingBoundary>
            )}
          </div>
        </article>

        {showLending && (
          <LendingBoundary resetKey={lending} onError={onLendingError}>
            <Panel
              title="Lending levels"
              icon={<Bank size={14} />}
              tag="SOL"
              size="l"
              stale={lf.level === "stale" ? (lf.ageMs !== null ? fmtAge(lf.ageMs) : "") : undefined}
              info={
                <InfoPopover label="the lending levels" anchor="lending">
                  Every borrower decoded from chain with each protocol&apos;s own liquidation rule. Buckets only.
                </InfoPopover>
              }
            >
              <LendingTiles lending={lending} mark={mark} />
            </Panel>
          </LendingBoundary>
        )}

        <Clusters map={m} mark={mark} />

        {showLending && (
          <LendingBoundary resetKey={lending} onError={onLendingError}>
            <ByProtocol lending={lending} nowMs={nowMs} />
          </LendingBoundary>
        )}
      </div>

      <ProAlertsWaitlist enabled={waitlistEnabled} page={`/map/${symbol}`} />
    </>
  );
}

/** A board card without the provenance footer: header (icon, title, market tag, stale badge, info button) + body. */
function Panel({ title, icon, tag, size, stale, info, children }: { title: string; icon?: ReactNode; tag?: string; size: "m" | "l"; /** Age text of the stale badge. */ stale?: string; info?: ReactNode; children: ReactNode }) {
  return (
    <article className="wcard" data-size={size} data-state={stale !== undefined ? "stale" : "idle"} aria-label={title}>
      <header className="wcard-h">
        {icon && <span className="wcard-ic">{icon}</span>}
        <h2>{title}</h2>
        {tag && <span className="wcard-venue">{tag}</span>}
        {info}
        {stale !== undefined && (
          <span className="wcard-age">
            <span className="badge" data-level="watch">
              <Alert size={12} strokeWidth={2.2} /> stale{stale ? ` · ${stale}` : ""}
            </span>
          </span>
        )}
      </header>
      <div className="wcard-b">{children}</div>
    </article>
  );
}

/** Lending debt liquidated by a 5% / 10% SOL move: the lending counterpart of the perps tiles, against the live mark. */
function LendingTiles({ lending, mark }: { lending: LendingMap; mark: number }) {
  return (
    <section className="grid grid-cols-2 gap-2 lg:grid-cols-3" aria-label="Lending liquidation levels">
      {[0.05, 0.1].map((p) => {
        const w = liquidatedWithin(lending, mark, p);
        return (
          <div key={p} className="tile p-3 sm:p-4">
            <div className="text-[13px] text-muted">{p * 100}% SOL move</div>
            <div className="num mt-1.5 flex flex-col gap-0.5 text-[15px] font-semibold">
              <span className="flex items-center gap-1.5">
                <ArrowDown size={14} className="text-lend-down" aria-hidden />
                <span className="sr-only">if SOL falls</span> {fmtUsd(w.long.usd, { compact: true })}
                <span className="text-[13px] font-normal text-muted">{w.long.n.toLocaleString("en-US")} borrowers</span>
              </span>
              <span className="flex items-center gap-1.5">
                <ArrowUp size={14} className="text-lend-up" aria-hidden />
                <span className="sr-only">if SOL rises</span> {fmtUsd(w.short.usd, { compact: true })}
                <span className="text-[13px] font-normal text-muted">{w.short.n.toLocaleString("en-US")} borrowers</span>
              </span>
            </div>
          </div>
        );
      })}
      <div className="tile col-span-2 p-3 sm:p-4 lg:col-span-1">
        <div className="text-[13px] text-muted">Debt with a SOL trigger</div>
        <div className="num mt-1.5 text-[20px] font-semibold tracking-tight">{fmtUsd(lending.totals.long.usd + lending.totals.short.usd, { compact: true })}</div>
        <div className="num mt-0.5 flex flex-wrap items-center gap-x-2 text-[13px] text-muted">
          <span className="flex items-center gap-1">
            <ArrowDown size={13} className="text-lend-down" aria-hidden />
            <span className="sr-only">if SOL falls</span>
            {fmtUsd(lending.totals.long.usd, { compact: true })}
          </span>
          <span className="flex items-center gap-1">
            <ArrowUp size={13} className="text-lend-up" aria-hidden />
            <span className="sr-only">if SOL rises</span>
            {fmtUsd(lending.totals.short.usd, { compact: true })}
          </span>
        </div>
      </div>
    </section>
  );
}

/** Coverage limit of the lending levels (safety information: always visible next to the chart). */
function LendingNotDrawn({ lending }: { lending: LendingMap }) {
  const present = LENDING_PROTOCOLS.flatMap((p) => (lending.protocols[p] ? [lending.protocols[p]!] : []));
  const partly = present.reduce((a, p) => ({ usd: a.usd + (p.partlySol?.usd ?? 0), n: a.n + (p.partlySol?.n ?? 0) }), { usd: 0, n: 0 });
  const unresolved = present.reduce((a, p) => a + p.unresolved, 0);
  if (partly.n === 0 && unresolved === 0) return null;
  return (
    <WarnLine data-testid="lending-not-drawn">
      <span className="num">
        Not drawn: {partly.n.toLocaleString("en-US")} borrowers ({fmtUsd(partly.usd, { compact: true })}) with a JLP leg; {unresolved.toLocaleString("en-US")} unpriced.
      </span>
    </WarnLine>
  );
}

function ByProtocol({ lending, nowMs }: { lending: LendingMap; nowMs: number }) {
  const rows = LENDING_PROTOCOLS.map((p) => ({ p, part: lending.protocols[p] }));
  return (
    <Panel title="By protocol" icon={<Bank size={14} />} size="l">
      <table className="w-full text-left text-[13px] text-muted">
        <thead>
          <tr>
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
                  <td className="py-1.5 text-right">
                    {fmtAge(Math.max(0, nowMs - Date.parse(part.generatedAt)))} ago{part.error ? ` (kept: ${part.error.replace("_", " ")})` : ""}
                  </td>
                </>
              ) : (
                <td className="py-1.5 text-right" colSpan={6}>
                  unavailable
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </Panel>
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
      <Panel title={title} icon={<i className={`h-2.5 w-2.5 rounded-sm ${cls}`} />} size="m">
        {rows.length === 0 ? (
          <p className="text-[13px] text-muted">None on this side of the mark.</p>
        ) : (
          <table className="w-full text-[13px]">
            <thead>
              <tr className="text-left text-[13px] text-muted">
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
      </Panel>
    );
  };
  return (
    <>
      {side("Largest long clusters", "bg-long", top.long)}
      {side("Largest short clusters", "bg-short", top.short)}
    </>
  );
}

function MapSkeleton() {
  return (
    <div className="board" aria-busy="true" aria-label="Loading the liquidation map">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} data-size="s" className="skeleton h-[120px]" style={{ borderRadius: "var(--radius-card)" }} />
      ))}
      {/* carries the shared map element's name while the snapshot loads, so the map card morphs into this place */}
      <div data-size="l" className="skeleton vt-map h-[460px]" style={{ borderRadius: "var(--radius-card)" }} />
    </div>
  );
}

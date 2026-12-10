"use client";
import { publishAskContext } from "@/lib/ask/bus";
import { TLink } from "@/components/ui/RouteTransition";
import { useCallback, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { usePolling } from "@/lib/hooks/usePolling";
import { fetchLendingMap, fetchMarketMap, type Origin } from "@/lib/data/fetchMap";
import { liquidatedWithin } from "@kroklabs/core/map/queries";
import { lendingFreshness } from "@/lib/data/freshness";
import { LENDING_PROTOCOLS, oldestPartAt, PROTOCOL_LABEL, type LendingMap } from "@/lib/data/lendingSchema";
import { useLiveMark } from "@/lib/hooks/useLiveMarks";
import type { MarketSymbol } from "@kroklabs/core/jupiter/constants";
import type { MarketMap } from "@kroklabs/core/map/schema";
import { fmtAge, fmtPrice, fmtUsd } from "@/lib/format";
import type { ReactNode } from "react";
import { Alert, ArrowDown, ArrowUp, Bank, Clock, Reset } from "@/components/ui/icons";
import InfoPopover, { WarnLine } from "@/components/ui/InfoPopover";
import { MoveBody } from "@/components/cards/bodies";
import LiquidationHistogram, { type SeriesMode } from "./LiquidationHistogram";
import LendingBoundary from "./LendingBoundary";
import ProAlertsWaitlist from "@/components/waitlist/ProAlertsWaitlist";
import { Badge, Segmented, Tile, Well } from "@/components/ui/primitives";
import { Button } from "@/components/ui/Button";
import { Surface } from "@/components/ui/Surface";
import { walls } from "@/lib/data/walls";
import type { HistoryView } from "@/lib/data/historyUrl";
import type { HistoryFrame } from "./MapHistory";

import PulseChip from "@/components/pulse/PulseChip";

// The history bar (scrubber, replay, share) is its own chunk, loaded when opened.
// Latest liquidations strip: its own small chunk, polled every 2 min (components/map/LiqFeedStrip.tsx).
const LiqFeedStrip = dynamic(() => import("./LiqFeedStrip"), { ssr: false });
const MapHistory = dynamic(() => import("./MapHistory"), {
  ssr: false,
  loading: () => <div className="skeleton h-[92px] rounded-lg" aria-busy="true" aria-label="Loading the map history" />,
});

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

export default function MapView({ symbol, waitlistEnabled = false, initial }: { symbol: MarketSymbol; waitlistEnabled?: boolean; /** A shared /at or /replay URL. */ initial?: HistoryView }) {
  // Ask Krok's page context (lib/ask/bus.ts): the map page, for its suggested questions.
  useEffect(() => (publishAskContext({ page: "map", wallet: null, kamino: [] }), () => publishAskContext(null)), []);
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
  const [historyOpen, setHistoryOpen] = useState(!!initial && initial.kind !== "live");
  // What the history bar puts on the chart (a stored hour or a replay frame); null = the live map.
  const [frame, setFrame] = useState<HistoryFrame | null>(null);
  const onFrame = useCallback((f: HistoryFrame | null) => setFrame(f), []);
  // The view the bar opens on: the shared URL's the first time, then the latest hour.
  const [startView, setStartView] = useState<HistoryView>(initial ?? { kind: "live" });
  const closeHistory = useCallback(() => {
    setHistoryOpen(false);
    setFrame(null);
    setStartView({ kind: "live" });
  }, []);
  const m = frame?.map ?? map.data;
  const mark = frame ? frame.mark : (live.data ?? map.data?.mark ?? null);
  const lending = !frame && lendingPoll.data && lendingPoll.data !== broken ? lendingPoll.data : null;
  const historyBar = historyOpen ? <MapHistory symbol={symbol} initial={startView} onFrame={onFrame} onWin={setWin} onClose={closeHistory} /> : null;

  return (
    <div className="flex flex-col gap-4">
      <div className="pagehead justify-between">
        <div>
          <p className="eyebrow">Jupiter Perps · {symbol}</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">Liquidation map</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <PulseChip place="page" />
          <Segmented mode="nav" label="Market" value={symbol} options={SYMBOLS.map((s) => ({ value: s, label: s, href: `/map/${s}` }))} />
        </div>
      </div>

      {!m && map.loading && <MapSkeleton />}
      {!m && !map.loading && map.error && (
        <Surface role="alert" variant="panel" className="flex flex-col items-start gap-3 p-6">
          <WarnLine>Map unavailable ({map.error}). Retrying.</WarnLine>
          <Button onClick={() => map.refresh()}>
            <Reset size={14} /> Retry
          </Button>
        </Surface>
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
          history={frame}
          historyBar={historyBar}
          historyOpen={historyOpen}
          onHistory={() => (historyOpen ? closeHistory() : setHistoryOpen(true))}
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
  /** A stored hour or a replay frame is shown instead of the live map (components/map/MapHistory.tsx). */
  history?: Pick<HistoryFrame, "label" | "center" | "swept"> | null;
  /** The history bar, shown inside the chart card above the chart. */
  historyBar?: ReactNode;
  historyOpen?: boolean;
  onHistory?: () => void;
}

/**
 * The loaded map (pure props; rendered on the server in tests). The perps view is the default and matches the map
 * without lending: lending tiles, the lending age and the lending notes appear only in the Lending / Both views, and
 * every lending element sits behind LendingBoundary, so a malformed or partial lending file can only remove lending.
 * Copy review 2026-12-08: a plain stat strip instead of four cards, the chart card has no header of its own (the
 * chart title is its header), method prose lives on /method (info popovers link there).
 */
export function MapBody({ symbol, map: m, mark, liveOk, liveFailed, lending: raw, series, onSeries, win, onWin, onLendingError, waitlistEnabled = false, nowMs, history = null, historyBar = null, historyOpen = false, onHistory }: MapBodyProps) {
  const at = Date.parse(m.generatedAt);
  const age = Number.isFinite(at) ? Math.max(0, nowMs - at) : null;
  const stale = !history && age !== null && age > STALE_MS;
  const lf = lendingFreshness(raw ? oldestPartAt(raw) : null, nowMs);
  const lending = raw && (lf.level === "fresh" || lf.level === "stale") ? raw : null;
  const mode: SeriesMode = lending ? series : "perps";
  const showLending = lending !== null && mode !== "perps";
  // keyed by the window so the grow wave replays when it changes (M14)
  const perpsChart = <LiquidationHistogram key={`perps:${win}`} map={m} mark={mark} windowPct={win} height={360} center={history?.center} swept={history?.swept} />;
  const notDrawn = m.overflow.below.longN + m.overflow.above.shortN;

  return (
    <>
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted" data-state={stale ? "stale" : undefined}>
        <span className="flex items-center gap-2">
          <span className="live-dot" data-level={stale || history ? "watch" : "safe"} data-live={!stale && !history} />
          <span>
            <span className="num font-medium text-ink">{(m.totals.long.n + m.totals.short.n).toLocaleString("en-US")}</span> positions
          </span>
        </span>
        {history ? (
          <span className="num font-medium text-ink" data-testid="map-time">
            · {history.label}
          </span>
        ) : (
          <span className="num">· {age !== null ? fmtAge(age) : "?"} old</span>
        )}
        {stale && (
          <Badge level="watch">
            <Alert size={13} /> older than 30 min
          </Badge>
        )}
        {liveFailed && !history && <span>live price unavailable: snapshot mark shown</span>}
        {showLending && lf.ageMs !== null && (
          <LendingBoundary resetKey={lending} onError={onLendingError}>
            <span className="num">
              · lending {fmtAge(lf.ageMs)} old
              {lf.level === "stale" && (
                <Badge level="watch" className="ml-2">
                  <Alert size={13} /> older than 4 h
                </Badge>
              )}
            </span>
          </LendingBoundary>
        )}
      </p>

      <section className="grid grid-cols-2 gap-2 lg:grid-cols-4" aria-label={`${symbol} market numbers`} data-testid="map-stats">
        <Tile className="min-w-0 p-3 sm:p-4">
          <h2 className="text-[13px] font-normal text-muted">{history ? "Mark" : "Live mark"}</h2>
          <div className="num mt-1 text-[20px] font-semibold leading-tight tracking-tight">{fmtPrice(mark)}</div>
          {!liveOk && !history && <div className="mt-0.5 text-[13px] text-muted">Snapshot mark: live price unavailable.</div>}
          <div className="mt-0.5 text-[13px] text-muted">Powered by Jupiter</div>
        </Tile>
        <Tile className="min-w-0 p-3 sm:p-4">
          <h2 className="text-[13px] font-normal text-muted">Open interest</h2>
          <div className="num mt-1 text-[20px] font-semibold leading-tight tracking-tight">{fmtUsd(m.totals.long.usd + m.totals.short.usd, { compact: true })}</div>
          <div className="num mt-0.5 text-[13px] text-muted">
            {fmtUsd(m.totals.long.usd, { compact: true })} long · {fmtUsd(m.totals.short.usd, { compact: true })} short
          </div>
        </Tile>
        {([5, 10] as const).map((p) => (
          <Tile key={p} className="min-w-0 p-3 sm:p-4">
            <h2 className="mb-1 text-[13px] font-normal text-muted">{p}% move</h2>
            <MoveBody w={liquidatedWithin(m, mark, p / 100)} pct={p} />
          </Tile>
        ))}
      </section>

      {!history && <LiqFeedStrip symbol={symbol} />}

      <div className="board" role="region" aria-label={`${symbol} liquidation map cards`}>
        <Surface as="article" data-card="map" data-size="l" data-state={stale ? "stale" : "live"} aria-labelledby="map-chart-title" style={{ viewTransitionName: "c-map" }}>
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
                {onHistory && (
                  <Button size="sm" variant={historyOpen ? "secondary" : "ghost"} aria-expanded={historyOpen} aria-controls="map-history" onClick={onHistory}>
                    <Clock size={14} /> History
                  </Button>
                )}
                {lending && (
                  <Segmented mode="pressed" label="Series" value={mode} options={SERIES.map((x) => ({ value: x.id, label: x.label }))} onChange={(v) => onSeries?.(v)} />
                )}
                <Segmented
                  mode="pressed"
                  label="Price window around the mark"
                  value={win}
                  options={WINDOWS.map((w) => ({ value: w, label: <>±{w * 100}%</> }))}
                  onChange={(v) => onWin?.(v)}
                  itemClassName="num"
                />
              </div>
            </div>
            {historyBar && <div id="map-history">{historyBar}</div>}
            <Well>
              {showLending ? (
                <LendingBoundary resetKey={lending} onError={onLendingError} fallback={perpsChart}>
                  <LiquidationHistogram key={`${mode}:${win}`} map={m} mark={mark} windowPct={win} height={360} lending={lending} mode={mode} />
                </LendingBoundary>
              ) : (
                perpsChart
              )}
            </Well>
            <Walls map={m} mark={history?.swept ? history.swept.start : mark} />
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
        </Surface>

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
    <Surface as="article" data-size={size} data-state={stale !== undefined ? "stale" : "idle"} aria-label={title}>
      <header className="wcard-h">
        {icon && <span className="wcard-ic">{icon}</span>}
        <h2>{title}</h2>
        {tag && <span className="wcard-venue">{tag}</span>}
        {info}
        {stale !== undefined && (
          <span className="wcard-age">
            <Badge level="watch">
              <Alert size={12} strokeWidth={2.2} /> stale{stale ? ` · ${stale}` : ""}
            </Badge>
          </span>
        )}
      </header>
      <div className="wcard-b">{children}</div>
    </Surface>
  );
}

/** Lending debt liquidated by a 5% / 10% SOL move: the lending counterpart of the perps tiles, against the live mark. */
function LendingTiles({ lending, mark }: { lending: LendingMap; mark: number }) {
  return (
    <section className="grid grid-cols-2 gap-2 lg:grid-cols-3" aria-label="Lending liquidation levels">
      {[0.05, 0.1].map((p) => {
        const w = liquidatedWithin(lending, mark, p);
        return (
          <Tile key={p} className="p-3 sm:p-4">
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
          </Tile>
        );
      })}
      <Tile className="col-span-2 p-3 sm:p-4 lg:col-span-1">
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
      </Tile>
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

/** Biggest walls: the largest clusters of levels still ahead of the mark, both sides, under the chart. */
function Walls({ map, mark }: { map: MarketMap; mark: number }) {
  const top = walls(map, mark, 5);
  if (!top.length) return null;
  const max = Math.max(...top.map((w) => w.usd));
  return (
    <section aria-labelledby="walls-title" data-testid="map-walls">
      <h3 id="walls-title" className="text-[13px] font-semibold">
        Biggest walls
      </h3>
      <ol className="num mt-1 grid gap-x-6 text-[13px] sm:grid-cols-2">
        {top.map((w) => (
          <li key={`${w.side}${w.lo}`} className="relative flex items-center gap-2 py-1">
            <span className={`absolute inset-y-0.5 left-0 rounded-sm opacity-15 ${w.side === "long" ? "bg-long" : "bg-short"}`} style={{ width: `${(w.usd / max) * 100}%` }} aria-hidden />
            {w.side === "long" ? <ArrowDown size={13} className="relative ml-1 text-long" aria-hidden /> : <ArrowUp size={13} className="relative ml-1 text-short" aria-hidden />}
            <span className="sr-only">{w.side === "long" ? "Longs" : "Shorts"} at</span>
            <span className="relative font-medium">{fmtPrice(w.price)}</span>
            <span className="relative">{fmtUsd(w.usd, { compact: true })}</span>
            <span className="relative ml-auto text-muted">
              {w.n.toLocaleString("en-US")} pos. · {(w.dist * 100).toFixed(1).replace("-", "−")}%
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function MapSkeleton() {
  return (
    <div className="board" aria-busy="true" aria-label="Loading the liquidation map">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} data-size="s" className="skeleton h-[120px] rounded-[var(--radius-card)]" />
      ))}
      {/* carries the shared map element's name while the snapshot loads, so the map card morphs into this place */}
      <div data-size="l" className="skeleton vt-map h-[460px] rounded-[var(--radius-card)]" />
    </div>
  );
}

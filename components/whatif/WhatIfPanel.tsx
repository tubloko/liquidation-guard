"use client";
// B5 what-if price slider. Drag the underlying price: every position's PnL, margin buffer, distance and status update
// locally (pure math, no network on drag); markers show where each position is liquidated; the Jupiter market map says
// how much real open interest liquidates between the slider and your liquidation price.
//
// Interaction: the chart IS the slider. A native range input is stretched over it (drag anywhere, click to move,
// arrows = 0.1%, PageUp/PageDown, Home/End; vertical page scroll still works on touch). The visible handle is drawn
// in SVG at the exact same x as the input's thumb centre (chart is drawn 1:1 in px, padding = half a thumb).
// "Jump" buttons glide the value itself, so every number on screen is the exact math at each frame.
//
// Multi-wallet seam: pass positions of ALL wallets and `tags` (position id -> wallet); the order of death, the
// markers and the rows then cover every wallet, each row carrying its wallet chip.
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MarketMap } from "@/lib/data/mapSchema";
import {
  cascade, evaluate, firstToDie, liqMove, liquidatesBefore, liquidationOrder, sliderRange, type WhatIfPosition,
} from "@/lib/risk-core/whatIf";
import type { WalletTag } from "@/lib/watchlist/types";
import { fmtAge, fmtPct, fmtPrice, fmtUsd } from "@/lib/format";
import { mapFreshness } from "@/lib/data/freshness";
import { rebin, type Bin } from "@/components/ui/bins";
import { prefersReducedMotion, useGlide, useWidth } from "@/components/ui/hooks";
import { DistanceBar, RiskBadge, riskLevel, type RiskLevel } from "@/components/ui/risk";
import { ArrowDown, ArrowUp, Layers, Reset, Sliders } from "@/components/ui/icons";
import { WalletChip } from "@/components/watchlist/WalletChip";

const STEP = 0.001;
const signedPct = (f: number) => `${f > 0 ? "+" : f < 0 ? "−" : ""}${(Math.abs(f) * 100).toFixed(1)}%`;

interface Props {
  positions: WhatIfPosition[];
  maps: Partial<Record<string, MarketMap>>;
  /** Jupiter marks by market (reference price of a tab when present). */
  marks: Partial<Record<string, number>>;
  /** Optional wallet of each position (multi-wallet cockpit): position id -> wallet chip. */
  tags?: Record<string, WalletTag>;
  /** Inside a board card: no card chrome and no title of its own (the card has them). */
  bare?: boolean;
}

function WhatIfPanel({ positions, maps, marks, tags, bare = false }: Props) {
  // Markets ordered by their closest liquidation (the riskiest market opens first).
  const markets = useMemo(() => {
    const closest = new Map<string, number>();
    for (const p of positions) {
      const m = Math.abs(liqMove(p) ?? Infinity);
      closest.set(p.underlying, Math.min(closest.get(p.underlying) ?? Infinity, m));
    }
    return [...closest.keys()].sort((a, b) => closest.get(a)! - closest.get(b)! || a.localeCompare(b));
  }, [positions]);
  const [market, setMarket] = useState<string | null>(null);
  const active = market && markets.includes(market) ? market : markets[0] ?? null;
  if (!active) return null;
  return (
    <section id="whatif" aria-labelledby={bare ? undefined : "whatif-h"} aria-label={bare ? "What-if price slider" : undefined} className={bare ? "flex flex-col gap-4" : "card flex flex-col gap-4 p-4 sm:p-6"}>
      <div className={`flex flex-wrap items-center justify-between gap-3 ${bare && markets.length < 2 ? "hidden" : ""}`}>
        <div className={bare ? "text-xs text-muted" : "hidden"}>Drag the chart.</div>
        <div className={bare ? "hidden" : "flex items-center gap-3"}>
          <span className="grid h-9 w-9 place-items-center rounded-lg bg-surface-2 text-accent ring-1 ring-line">
            <Sliders size={18} />
          </span>
          <div>
            <h2 id="whatif-h" className="text-lg font-semibold leading-tight tracking-tight">
              What if the price moves?
            </h2>
            <p className="text-xs text-muted">Drag the chart. Nothing is fetched while you drag.</p>
          </div>
        </div>
        {markets.length > 1 && (
          <div role="tablist" aria-label="Market" className="seg">
            {markets.map((m) => (
              <button key={m} role="tab" aria-selected={m === active} onClick={() => setMarket(m)}>
                {m}
              </button>
            ))}
          </div>
        )}
      </div>
      <MarketSlider
        key={active}
        market={active}
        positions={positions.filter((p) => p.underlying === active)}
        map={maps[active] ?? null}
        refMark={marks[active] ?? positions.find((p) => p.underlying === active)!.mark}
        tags={tags}
      />
    </section>
  );
}
export default memo(WhatIfPanel);

function MarketSlider({ market, positions, map, refMark, tags }: { market: string; positions: WhatIfPosition[]; map: MarketMap | null; refMark: number; tags?: Record<string, WalletTag> }) {
  const [move, setMoveState] = useState(0);
  const moveRef = useRef(0);
  const setMove = useCallback((m: number) => {
    moveRef.current = m;
    setMoveState(m);
  }, []);
  const getMove = useCallback(() => moveRef.current, []);
  const { glide, cancel } = useGlide(setMove, getMove);
  const range = useMemo(() => sliderRange(positions), [positions]);
  useEffect(() => setMove(Math.max(-range, Math.min(range, moveRef.current))), [range, setMove]);
  const price = refMark * (1 + move);
  const results = useMemo(() => positions.map((p) => ({ p, r: evaluate(p, move) })), [positions, move]);
  const dead = useMemo(() => liquidationOrder(positions, move), [positions, move]);
  const down = useMemo(() => firstToDie(positions, "down"), [positions]);
  const up = useMemo(() => firstToDie(positions, "up"), [positions]);
  const focus = move > 0 ? up ?? down : down ?? up;
  const jupMark = positions.find((p) => p.venue === "jupiter")?.mark ?? refMark;
  const mapAge = mapFreshness(map?.generatedAt, Date.now());
  const overlay = useMemo(() => {
    if (!map) return null;
    const here = jupMark * (1 + move);
    const casc = move === 0 ? null : cascade(map, jupMark, here);
    let between: { usd: number; n: number; liq: number; beyond: boolean; side: "long" | "short" } | null = null;
    if (focus) {
      const liqJ = focus.p.venue === "jupiter" && focus.p.liq !== null ? focus.p.liq : jupMark * (1 + focus.move);
      // One definition with the positions table's "Liquidates first" (whatIf.liquidatesBefore -> aheadInQueue).
      const { beyond, ...s } = liquidatesBefore(map, focus.p.side, jupMark, liqJ, here);
      between = { ...s, liq: liqJ, beyond, side: focus.p.side };
    }
    return { casc, between };
  }, [map, jupMark, move, focus]);

  // Snap outward to the step grid so a jump lands at or just past the liquidation price (never just short of it).
  const jump = (m: number) => glide(Math.max(-range, Math.min(range, Number(((m < 0 ? Math.floor(m / STEP) : Math.ceil(m / STEP)) * STEP).toFixed(4)))));
  const anyDead = dead.length > 0;

  // "Haptic" beat when one more position dies: a short thud on the status + a flash on the chart (+ vibration on phones).
  const [hit, setHit] = useState(0);
  const prevDead = useRef(0);
  useEffect(() => {
    if (dead.length > prevDead.current) {
      setHit((h) => h + 1);
      if (!prefersReducedMotion()) {
        try {
          navigator.vibrate?.(16);
        } catch {}
      }
    }
    prevDead.current = dead.length;
  }, [dead.length]);

  // Display-only sums over the rows below.
  const pnlSum = results.reduce((s, x) => s + x.r.pnlUsd, 0);
  const minBuffer = results.reduce((m, x) => Math.min(m, x.r.bufferUsd), Infinity);
  const nearest = results.filter((x) => !x.r.liquidated && x.r.distance !== null).sort((a, b) => a.r.distance! - b.r.distance!)[0] ?? null;
  const level: RiskLevel = anyDead ? "liquidated" : nearest ? riskLevel(nearest.r.state, nearest.r.distance) : "safe";

  return (
    <div className="flex flex-col gap-4">
      {/* Readout */}
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div>
          <div className="eyebrow">{market} price · what-if</div>
          <div className="mt-1 flex flex-wrap items-baseline gap-x-3">
            <span className="num text-[2.5rem] font-semibold leading-none tracking-[-0.04em] sm:text-5xl">{fmtPrice(price)}</span>
            <span className={`num text-base font-medium ${move === 0 ? "text-muted" : move < 0 ? "text-short" : "text-long"}`}>
              {move === 0 ? "at the mark" : signedPct(move)}
            </span>
          </div>
          <div className="num mt-1.5 text-xs text-muted">
            {move === 0 ? `${market} at the current mark` : `${signedPct(move)} from the mark ${fmtPrice(refMark)}`}
          </div>
        </div>
        <div key={hit} data-level={level} className={`flex items-center gap-3 rounded-xl border px-3.5 py-2.5 ${hit > 0 && anyDead ? "thud" : ""}`}
          style={{ borderColor: "color-mix(in srgb, var(--lvl) 40%, transparent)", background: "color-mix(in srgb, var(--lvl) 9%, transparent)" }}>
          <RiskBadge level={level} />
          <div className="text-sm leading-tight">
            {anyDead ? (
              <>
                <div className="font-semibold">
                  <span className="num">{dead.length}</span> of <span className="num">{positions.length}</span> position{positions.length === 1 ? "" : "s"} gone
                </div>
                <div className="num text-xs text-muted">at {fmtPrice(price)}</div>
              </>
            ) : nearest ? (
              <>
                <div className="font-semibold">
                  <span className="num lvl-text">{fmtPct(nearest.r.distance)}</span> from liquidation
                </div>
                <div className="num text-xs text-muted">first to go at {fmtPrice(nearest.p.liq)}</div>
              </>
            ) : (
              <div className="text-muted">No liquidation price in this market</div>
            )}
          </div>
        </div>
      </div>

      <Strip positions={positions} map={map} refMark={refMark} jupMark={jupMark} range={range} move={move} down={down} up={up} hit={hit} tags={tags}>
        <label htmlFor={`whatif-${market}`} className="sr-only">
          {market} price
        </label>
        <input
          id={`whatif-${market}`}
          type="range"
          min={-range}
          max={range}
          step={STEP}
          value={move}
          onPointerDown={cancel}
          onChange={(e) => {
            cancel();
            setMove(Number(e.target.value));
          }}
          aria-valuetext={`${market} ${fmtPrice(price)}, ${signedPct(move)} from mark`}
          className="whatif-range"
        />
      </Strip>

      <div className="flex flex-wrap gap-2">
        {down && (
          <button className="btn" onClick={() => jump(down.move)}>
            <ArrowDown size={14} className="text-danger" /> Jump to first liquidation <span className="num text-muted">({signedPct(down.move)})</span>
          </button>
        )}
        {up && (
          <button className="btn" onClick={() => jump(up.move)}>
            <ArrowUp size={14} className="text-danger" /> Jump to first liquidation <span className="num text-muted">({signedPct(up.move)})</span>
          </button>
        )}
        <button className="btn btn-ghost" onClick={() => glide(0)} disabled={move === 0}>
          <Reset size={14} /> Reset to mark
        </button>
      </div>

      {/* Numbers at this price */}
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <Tile label={positions.length > 1 ? `PnL · ${positions.length} positions` : "PnL at this price"} value={fmtUsd(pnlSum, { sign: true, compact: Math.abs(pnlSum) >= 1e5 })} tone={pnlSum > 0 ? "long" : pnlSum < 0 ? "short" : undefined} />
        <Tile
          label={positions.length > 1 ? "Thinnest margin buffer" : "Margin buffer"}
          value={Number.isFinite(minBuffer) ? fmtUsd(minBuffer, { sign: true, compact: Math.abs(minBuffer) >= 1e5 }) : "—"}
          sub="equity above the liq. threshold"
          tone={minBuffer <= 0 ? "danger" : undefined}
        />
        <Tile
          label={overlay?.between ? (overlay.between.beyond ? "Liquidated with you" : "Liquidates before you") : "Real open interest"}
          value={overlay?.between ? fmtUsd(overlay.between.usd, { compact: true }) : "—"}
          sub={overlay?.between ? `${overlay.between.n.toLocaleString("en-US")} real ${overlay.between.side} positions` : map ? "no liquidation price" : "market map not loaded"}
          icon
        />
        <Tile
          label="Wiped out on the way here"
          value={overlay?.casc ? fmtUsd(overlay.casc.sum.usd, { compact: true }) : map ? "$0.00" : "—"}
          sub={overlay?.casc ? `${overlay.casc.sum.n.toLocaleString("en-US")} ${overlay.casc.side}s in the snapshot` : "move the price to see the cascade"}
        />
      </div>

      <div aria-live="polite" className="flex flex-col gap-1.5 text-sm">
        {focus && (
          <p data-state="liquidated" className="font-medium">
            <span className="state-text">
              You are liquidated at <span className="num">{fmtPrice(focus.p.mark * (1 + focus.move))}</span> (<span className="num">{signedPct(focus.move)}</span>)
            </span>{" "}
            <span className="font-normal text-muted">· {focus.p.label}</span>
          </p>
        )}
        {!focus && <p className="text-muted">No price in this market liquidates these positions on its own.</p>}
        {anyDead && (
          <p data-state="liquidated">
            <span className="state-text font-semibold">
              At <span className="num">{fmtPrice(price)}</span>: {dead.length} of {positions.length} liquidated
            </span>
            <span className="text-muted"> · order: {dead.map((p) => p.label).join(" → ")}</span>
          </p>
        )}
        {overlay?.between && (
          <p className="flex items-start gap-2 text-muted">
            <Layers size={15} className="mt-0.5 shrink-0 text-accent" />
            <span>
              {overlay.between.beyond ? (
                <>
                  Between the mark and your liquidation price, <b className="num text-ink">{fmtUsd(overlay.between.usd, { compact: true })}</b> of Jupiter{" "}
                  {overlay.between.side}s ({overlay.between.n} positions) is liquidated with you.
                </>
              ) : (
                <>
                  <b className="num text-ink">{fmtUsd(overlay.between.usd, { compact: true })}</b> of real Jupiter {overlay.between.side} open interest (
                  {overlay.between.n} positions) liquidates between here and your liquidation price <span className="num">{fmtPrice(overlay.between.liq)}</span>.
                </>
              )}
            </span>
          </p>
        )}
        {overlay?.casc && overlay.casc.sum.usd > 0 && (
          <p className="sr-only">
            Moving the price here liquidates {fmtUsd(overlay.casc.sum.usd, { compact: true })} of Jupiter {overlay.casc.side}s ({overlay.casc.sum.n} positions)
            in the market snapshot.
          </p>
        )}
        {!map && positions.some((p) => p.venue === "jupiter") && <p className="text-muted">Market map not loaded (or its snapshot is too old): no open-interest overlay.</p>}
        {map && mapAge.level === "stale" && mapAge.ageMs !== null && (
          <p data-level="watch" className="lvl-text text-xs">
            The open-interest numbers come from a market-map snapshot {fmtAge(mapAge.ageMs)} old (the collector is a GitHub schedule, which can run late).
          </p>
        )}
      </div>

      {/* Positions at this price */}
      <div role="table" aria-label={`Positions at ${fmtPrice(price)}`} className="overflow-hidden rounded-xl border border-line">
        <div role="row" className="hidden grid-cols-[minmax(0,2.2fr)_1fr_1fr_1fr_1fr_minmax(150px,1.3fr)] gap-3 border-b border-line bg-surface-2 px-4 py-2 text-[11px] uppercase tracking-wider text-faint md:grid">
          <span role="columnheader">Position</span>
          <span role="columnheader" className="text-right">Price</span>
          <span role="columnheader" className="text-right">PnL</span>
          <span role="columnheader" className="text-right" title="Equity above the liquidation threshold">Margin buffer</span>
          <span role="columnheader" className="text-right">Liq. price</span>
          <span role="columnheader">Distance</span>
        </div>
        {results.map(({ p, r }) => {
          const lvl = riskLevel(r.state, r.distance);
          const tag = tags?.[p.id];
          return (
            <div
              key={p.id}
              role="row"
              data-state={r.state}
              data-level={lvl}
              className="grid grid-cols-1 gap-x-3 gap-y-1.5 border-b border-line px-4 py-3 text-sm transition-colors last:border-0 md:grid-cols-[minmax(0,2.2fr)_1fr_1fr_1fr_1fr_minmax(150px,1.3fr)] md:items-center"
              style={r.liquidated ? { background: "color-mix(in srgb, var(--liquidated) 8%, transparent)" } : undefined}
            >
              <div role="cell" className="mb-1 flex flex-wrap items-center gap-2 md:mb-0">
                <RiskBadge level={lvl} label={r.liquidated ? "LIQUIDATED" : undefined} />
                <span className={`font-medium ${r.liquidated ? "line-through decoration-[var(--liquidated)]/60" : ""}`}>{p.label}</span>
                {tag && <WalletChip wallet={tag} />}
              </div>
              <Cell label="Price" value={fmtPrice(r.price)} />
              <Cell label="PnL" value={fmtUsd(r.pnlUsd, { sign: true })} className={r.pnlUsd > 0 ? "text-long" : r.pnlUsd < 0 ? "text-short" : ""} />
              <Cell label="Margin buffer" value={fmtUsd(r.bufferUsd, { sign: true })} className={r.bufferUsd <= 0 ? "text-danger" : ""} />
              <Cell label="Liq. price" value={p.liq === null ? "none" : fmtPrice(p.liq)} />
              <div role="cell">
                <div className="flex items-center justify-between gap-2 md:justify-start">
                  <span className="text-xs text-muted md:hidden">Distance</span>
                  <span className="num lvl-text font-semibold">{r.liquidated ? "—" : fmtPct(r.distance)}</span>
                </div>
                <DistanceBar distance={r.distance} level={lvl} className="mt-1.5" />
              </div>
            </div>
          );
        })}
      </div>
      <p className="text-xs leading-relaxed text-faint">
        Each position is evaluated at its own venue&apos;s mark moved by the same %. Jupiter: PnL after close and borrow fees; liquidation when
        equity reaches size/max leverage + fees. Phoenix: other markets in the subaccount are held at their current mark. Liquidation
        prices themselves drift slowly as borrow fees / funding accrue.
      </p>
    </div>
  );
}

function Cell({ label, value, className = "" }: { label: string; value: string; className?: string }) {
  return (
    <div role="cell" className="flex items-baseline justify-between gap-2 md:block md:text-right">
      <span className="text-xs text-muted md:hidden">{label}</span>
      <span className={`num ${className}`}>{value}</span>
    </div>
  );
}

function Tile({ label, value, sub, tone, icon }: { label: string; value: string; sub?: string; tone?: "long" | "short" | "danger"; icon?: boolean }) {
  return (
    <div className="tile min-w-0 p-3">
      <div className="flex items-start gap-1.5 text-xs leading-tight text-muted">
        {icon && <Layers size={12} className="shrink-0 text-accent" />}
        {label}
      </div>
      <div className={`num mt-1 truncate text-lg font-semibold tracking-tight sm:text-xl ${tone === "long" ? "text-long" : tone === "short" ? "text-short" : tone === "danger" ? "text-danger" : ""}`}>
        {value}
      </div>
      {sub && <div className="mt-0.5 text-[11px] leading-tight text-faint">{sub}</div>}
    </div>
  );
}

// ---- chart -------------------------------------------------------------------------------------------------------
const THUMB = 44; // px, must equal the thumb width of .whatif-range
const PAD = THUMB / 2;
const TOP = 32;

interface BarGeom { x: number; w: number; long: number; short: number }

/** Static bars, memoised: they do not re-render while the slider moves. */
const Bars = memo(function Bars({ bars, base, y, opacity }: { bars: BarGeom[]; base: number; y: (v: number) => number; opacity: number }) {
  return (
    <g opacity={opacity}>
      {bars.map((b) => (
        <g key={b.x}>
          {b.long > 0 && <rect x={b.x} y={y(b.long)} width={b.w} height={Math.max(1, base - y(b.long))} rx={Math.min(1.5, b.w / 2)} fill="var(--long)" />}
          {b.short > 0 && <rect x={b.x} y={y(b.short)} width={b.w} height={Math.max(1, base - y(b.short))} rx={Math.min(1.5, b.w / 2)} fill="var(--short)" />}
        </g>
      ))}
    </g>
  );
});

/** Heat strip under the axis: the same bins as opacity (√ scale), so clusters stay visible next to a dominant bar. */
const Heat = memo(function Heat({ bars, top, maxY }: { bars: BarGeom[]; top: number; maxY: number }) {
  return (
    <g>
      {bars.map((b) => {
        const v = Math.max(b.long, b.short);
        return v > 0 ? <rect key={b.x} x={b.x} y={top} width={b.w + 0.6} height={5} fill={b.long >= b.short ? "var(--long)" : "var(--short)"} opacity={0.15 + 0.85 * Math.sqrt(v / maxY)} /> : null;
      })}
    </g>
  );
});

type Die = { p: WhatIfPosition; move: number } | null;

function Strip({ positions, map, refMark, jupMark, range, move, down, up, hit, tags, children }: {
  positions: WhatIfPosition[]; map: MarketMap | null; refMark: number; jupMark: number; range: number; move: number;
  down: Die; up: Die; hit: number; tags?: Record<string, WalletTag>; children: React.ReactNode;
}) {
  const [ref, W] = useWidth<HTMLDivElement>(800);
  const small = W < 520;
  const H = small ? 208 : 248;
  const base = H - 38;
  const inner = W - 2 * PAD;
  const x = useCallback((m: number) => PAD + ((m + range) / (2 * range)) * inner, [range, inner]);

  const bins: Bin[] = useMemo(() => (map ? rebin(map, jupMark * (1 - range), jupMark * (1 + range), inner, 3) : []), [map, jupMark, range, inner]);
  const maxY = Math.max(1, ...bins.map((b) => Math.max(b.long, b.short)));
  const y = useCallback((v: number) => base - (v / maxY) * (base - TOP - 6), [base, maxY]);
  const bars: BarGeom[] = useMemo(
    () =>
      bins.map((b) => {
        const a = x(Math.max(b.p0 / jupMark - 1, -range)), z = x(Math.min(b.p1 / jupMark - 1, range));
        return { x: a, w: Math.max(1, z - a - 0.75), long: b.long, short: b.short };
      }),
    [bins, x, jupMark, range],
  );

  const markers = positions.map((p) => ({ p, m: liqMove(p) })).filter((q) => q.m !== null && Math.abs(q.m!) <= range) as { p: WhatIfPosition; m: number }[];
  const xm = x(move), x0 = x(0);
  const ticks = (small ? [-1, 0, 1] : [-1, -0.5, 0, 0.5, 1]).map((k) => k * range);
  const flagX = (v: number, half: number) => Math.max(half + 2, Math.min(W - half - 2, v));
  const priceLabel = fmtPrice(refMark * (1 + move));
  const priceHalf = Math.max(34, priceLabel.length * 3.9 + 10);

  return (
    <div ref={ref} className="whatif-chart relative w-full select-none overflow-hidden rounded-xl border border-line bg-bg" style={{ height: H }}>
      <svg width={W} height={H} role="img" aria-label={`Liquidation map around ${fmtPrice(refMark)} with your liquidation prices`}>
        <defs>
          <linearGradient id="wi-dz-l" x1="1" y1="0" x2="0" y2="0">
            <stop offset="0" stopColor="var(--liquidated)" stopOpacity="0" />
            <stop offset="0.6" stopColor="var(--risk)" stopOpacity="0.1" />
            <stop offset="1" stopColor="var(--liquidated)" stopOpacity="0.34" />
          </linearGradient>
          <linearGradient id="wi-dz-r" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" stopColor="var(--liquidated)" stopOpacity="0" />
            <stop offset="0.6" stopColor="var(--risk)" stopOpacity="0.1" />
            <stop offset="1" stopColor="var(--liquidated)" stopOpacity="0.34" />
          </linearGradient>
          <pattern id="wi-hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="7" height="7" fill="var(--liquidated)" opacity="0.1" />
            <line x1="0" y1="0" x2="0" y2="7" stroke="var(--liquidated)" strokeWidth="1.5" opacity="0.22" />
          </pattern>
          <clipPath id="wi-sweep">
            <rect x={Math.min(x0, xm)} y={0} width={Math.abs(xm - x0)} height={H} />
          </clipPath>
        </defs>

        {/* danger gradient: from the mark toward your first liquidation; hatched beyond it */}
        {down && (
          <>
            <rect x={x(down.move)} y={TOP} width={Math.max(0, x0 - x(down.move))} height={base - TOP} fill="url(#wi-dz-l)" />
            <rect x={0} y={TOP} width={x(down.move)} height={base - TOP} fill="url(#wi-hatch)" />
          </>
        )}
        {up && (
          <>
            <rect x={x0} y={TOP} width={Math.max(0, x(up.move) - x0)} height={base - TOP} fill="url(#wi-dz-r)" />
            <rect x={x(up.move)} y={TOP} width={W - x(up.move)} height={base - TOP} fill="url(#wi-hatch)" />
          </>
        )}

        {/* real open interest: dim at rest, lit where the price has already swept through */}
        <Bars bars={bars} base={base} y={y} opacity={0.42} />
        <g clipPath="url(#wi-sweep)">
          <Bars bars={bars} base={base} y={y} opacity={1} />
        </g>
        <rect x={Math.min(x0, xm)} y={TOP} width={Math.abs(xm - x0)} height={base - TOP} fill="var(--text)" opacity={0.035} />

        {/* axis */}
        <line x1={0} x2={W} y1={base} y2={base} stroke="var(--border-strong)" />
        <Heat bars={bars} top={base + 3} maxY={maxY} />
        {ticks.map((t, i) => (
          <text key={t} x={x(t)} y={H - 9} fontSize={11} className="num" fill={t === 0 ? "var(--text)" : "var(--faint)"} textAnchor={i === 0 ? "start" : i === ticks.length - 1 ? "end" : "middle"}>
            {t === 0 ? fmtPrice(refMark) : small ? signedPct(t) : `${fmtPrice(refMark * (1 + t))}`}
          </text>
        ))}

        {/* mark */}
        <line x1={x0} x2={x0} y1={TOP - 6} y2={base} stroke="var(--mark)" strokeOpacity={0.7} strokeDasharray="3 4" />
        <text x={x0} y={TOP - 12} fontSize={10} textAnchor="middle" fill="var(--muted)" letterSpacing="0.08em">
          MARK
        </text>

        {/* liquidation lines */}
        {markers.map(({ p, m }) => {
          const main = (down && down.p.id === p.id) || (up && up.p.id === p.id);
          const label = `LIQ ${fmtPrice(p.liq)}`;
          const half = label.length * 3.6 + 9;
          return (
            <g key={p.id}>
              <line x1={x(m)} x2={x(m)} y1={main ? TOP - 4 : TOP + 4} y2={base} stroke="var(--liquidated)" strokeWidth={main ? 2 : 1.25} strokeOpacity={main ? 1 : 0.7} />
              {tags?.[p.id] && <circle cx={x(m)} cy={base - 5} r={4} fill={tags[p.id].color} stroke="var(--bg)" strokeWidth={1.5} />}
              {main ? (
                <g transform={`translate(${flagX(x(m), half)}, ${TOP - 15})`}>
                  <rect x={-half} y={-11} width={half * 2} height={20} rx={6} fill="var(--liquidated)" />
                  <text y={3.5} fontSize={11} fontWeight={700} textAnchor="middle" fill="var(--bg)" className="num">
                    {label}
                  </text>
                </g>
              ) : (
                <path d={`M${x(m) - 4} ${TOP - 2}h8l-4 6z`} fill="var(--liquidated)" />
              )}
            </g>
          );
        })}

        {/* flash when a position dies */}
        {hit > 0 && <rect key={hit} className="flash" x={0} y={0} width={W} height={H} fill="var(--liquidated)" opacity={0} pointerEvents="none" />}

        {/* handle: same x as the range thumb centre */}
        <g transform={`translate(${xm},0)`}>
          <line x1={0} x2={0} y1={TOP - 6} y2={H - 22} stroke="var(--accent)" strokeWidth={2} />
          <g className="grip">
            <rect x={-9} y={(TOP + base) / 2 - 17} width={18} height={34} rx={7} fill="var(--accent)" stroke="var(--bg)" strokeWidth={2} />
            <path d={`M-2.5 ${(TOP + base) / 2 - 6}v12M2.5 ${(TOP + base) / 2 - 6}v12`} stroke="var(--accent-ink)" strokeWidth={1.5} strokeLinecap="round" opacity={0.7} />
          </g>
        </g>
        <g transform={`translate(${flagX(xm, priceHalf)}, ${H - 13})`}>
          <rect x={-priceHalf} y={-10} width={priceHalf * 2} height={20} rx={6} fill="var(--accent)" />
          <text y={4} fontSize={11.5} fontWeight={700} textAnchor="middle" fill="var(--accent-ink)" className="num">
            {priceLabel}
          </text>
        </g>
      </svg>
      {children}
      {!map && positions.some((p) => p.venue === "jupiter") && (
        <span className="pointer-events-none absolute right-3 top-2 text-[11px] text-faint">open-interest overlay unavailable</span>
      )}
    </div>
  );
}

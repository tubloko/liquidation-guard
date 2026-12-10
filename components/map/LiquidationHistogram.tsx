"use client";
// Hand-written SVG histogram, drawn 1:1 in CSS px (measured width) so labels stay readable on a phone.
// x = liquidation price, bar = position size liquidating in that price bin. Longs sit below the mark (liquidated
// when price falls), shorts above it. Linear y-axis from zero. Hover / touch / arrow keys give exact values.
// The visible window is mark ± `windowPct`; the mark line follows live prices without refetching the map.
// Optional second series (SOL): lending debt by liquidation price (lib/data/lendingSchema.ts). mode "perps" (default)
// draws exactly the perps chart; "lending" draws the lending bars alone; "both" draws lending as a translucent
// step area behind the perps bars on one shared, linear y-axis (both are USD). Lending levels are prices from a
// snapshot up to a few hours old: a "SOL falls" level above the live mark (or a "SOL rises" level below it) has
// already been passed, so it is faded (`crossed`) and left out of every "liquidated by a x% move" number.
import { useMemo, useState } from "react";
import type { BucketMap, MarketMap } from "@kroklabs/core/map/schema";
import { fmtPrice, fmtUsd } from "@/lib/format";
import { binWidth, niceMax, rebin, rebinAbs, type Bin } from "@/components/ui/bins";
import { useSeen, useWidth } from "@/components/ui/hooks";

interface Props {
  map: MarketMap;
  mark: number;
  windowPct?: number;
  /** Chart height in px (plot + axes). */
  height?: number;
  /** Compact: no y labels, no band labels (hero / small screens). */
  compact?: boolean;
  /** Extra vertical markers, e.g. a wallet's liquidation price. */
  markers?: { price: number; label: string }[];
  /** Lending levels on the same price axis (SOL). Ignored unless `mode` is "lending" or "both". */
  lending?: BucketMap | null;
  mode?: SeriesMode;
  /** Centre of the price window when it is not the mark (map history: a replay keeps the window on its start). */
  center?: number;
  /** Cascade replay (lib/data/replay.ts): the path's running low / high from `start`. Bars passed are faded. */
  swept?: { start: number; lo: number; hi: number } | null;
}

export type SeriesMode = "perps" | "lending" | "both";
const WAVE = [0, 1, 2, 3, 4, 5, 6, 7];
/** A display bin: perps sides (long / short) and lending sides (down = SOL falls, up = SOL rises). */
interface Row extends Bin { down: number; downN: number; up: number; upN: number }
const withLending = (b: Bin): Row => ({ ...b, down: 0, downN: 0, up: 0, upN: 0 });

const pct = (f: number) => `${f > 0 ? "+" : f < 0 ? "−" : ""}${(Math.abs(f) * 100).toFixed(1)}%`;
/** Lending levels on the wrong side of the live mark: already passed since the snapshot. */
export const crossed = (b: { p0: number; p1: number }, mark: number) => {
  const mid = (b.p0 + b.p1) / 2;
  return { down: mid > mark, up: mid < mark };
};
const FADE = 0.3;

export default function LiquidationHistogram({ map, mark, windowPct = 0.25, height = 320, compact = false, markers = [], lending = null, mode: modeProp = "perps", center, swept = null }: Props) {
  const [ref, W] = useWidth<HTMLDivElement>(800);
  const [hover, setHover] = useState<number | null>(null);
  const small = W < 520;
  const PAD = { l: compact || small ? 4 : 52, r: 4, t: 30, b: 26 };
  const c0 = center ?? mark;
  const lo = c0 * (1 - windowPct);
  const hi = c0 * (1 + windowPct);
  const plotW = W - PAD.l - PAD.r;
  const base = height - PAD.b;
  const mode: SeriesMode = lending ? modeProp : "perps";
  const showPerps = mode !== "lending";
  const showLend = mode !== "perps";
  const bins: Row[] = useMemo(() => {
    if (mode === "perps" || !lending) return rebin(map, lo, hi, plotW, small ? 3 : 4).map(withLending);
    // Shared absolute bins so both series line up even when their grids differ.
    const w = binWidth(Math.max(map.step, lending.step), lo, hi, plotW, small ? 3 : 4);
    const by = new Map<number, Row>();
    const key = (b: Bin) => Math.round(b.p0 / w);
    if (mode === "both") for (const b of rebinAbs(map, lo, hi, w)) by.set(key(b), withLending(b));
    for (const b of rebinAbs(lending, lo, hi, w)) {
      const r = by.get(key(b)) ?? withLending({ p0: b.p0, p1: b.p1, long: 0, longN: 0, short: 0, shortN: 0 });
      r.down += b.long; r.downN += b.longN; r.up += b.short; r.upN += b.shortN;
      by.set(key(b), r);
    }
    return [...by.values()].sort((a, b) => a.p0 - b.p0);
  }, [map, lending, mode, lo, hi, plotW, small]);
  const perpsPeak = Math.max(0, ...bins.map((b) => (showPerps ? Math.max(b.long, b.short) : 0)));
  const lendVals = showLend ? bins.flatMap((b) => [b.down, b.up]).filter((v) => v > 0).sort((a, b) => a - b) : [];
  const lendPeak = lendVals.length ? lendVals[lendVals.length - 1] : 0;
  // "both": one linear axis from zero, but a few whale-sized lending bins must not flatten the perps bars. The axis
  // stops at max(1.5 x the perps peak, the 95th percentile of lending bins); taller lending bins are clipped at the
  // top and marked (▲), and the tooltip gives their exact value.
  const cap = mode === "both" && lendVals.length ? Math.max(perpsPeak * 1.5, lendVals[Math.floor(lendVals.length * 0.95)] ?? 0) : Infinity;
  const peak = Math.min(Math.max(perpsPeak, lendPeak), cap);
  const nice = niceMax(peak);
  const maxY = Math.max(1, peak * 1.06);
  const grid = [0.25, 0.5, 0.75, 1].map((k) => k * nice).filter((v) => v <= maxY);
  const x = (p: number) => PAD.l + ((p - lo) / (hi - lo)) * plotW;
  const y = (v: number) => base - (Math.min(v, maxY) / maxY) * (base - PAD.t);
  const clipped = mode === "both" && lendPeak > maxY;
  const anyCrossed = showLend && bins.some((b) => (b.down > 0 && crossed(b, mark).down) || (b.up > 0 && crossed(b, mark).up));
  const ticks = (small ? [-1, 0, 1] : [-1, -0.5, 0, 0.5, 1]).map((k) => c0 * (1 + k * windowPct));
  const bands = [0.05, 0.1].filter((b) => b < windowPct);
  const active: Row | null = hover !== null ? bins[hover] ?? null : null;

  const pick = (clientX: number, rect: DOMRect) => {
    const price = lo + ((clientX - rect.left - PAD.l) / plotW) * (hi - lo);
    let best = -1, d = Infinity;
    bins.forEach((b, i) => {
      const dd = price < b.p0 ? b.p0 - price : price > b.p1 ? price - b.p1 : 0;
      if (dd < d) (d = dd), (best = i);
    });
    setHover(best >= 0 && d <= (hi - lo) * 0.03 ? best : null);
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (!bins.length) return;
    if (e.key === "ArrowRight") setHover((h) => Math.min(bins.length - 1, (h ?? -1) + 1));
    else if (e.key === "ArrowLeft") setHover((h) => Math.max(0, (h ?? bins.length) - 1));
    else if (e.key === "Escape") setHover(null);
    else return;
    e.preventDefault();
  };
  const ax = active ? (x(Math.max(active.p0, lo)) + x(Math.min(active.p1, hi))) / 2 : 0;
  const tipLeft = Math.max(4, Math.min(W - 196, ax - 96));
  const gid = `g-${map.market}`;
  // Band of a bin for the grow wave: 0 at the mark, WAVE.length - 1 at the edge of the window.
  const bandOf = (b: { p0: number; p1: number }) => Math.min(WAVE.length - 1, Math.floor((Math.abs((b.p0 + b.p1) / 2 / c0 - 1) / windowPct) * WAVE.length));
  /** Replay: this bin's longs (shorts) were passed by the path's low (high). */
  const gone = (b: { p0: number; p1: number }) => {
    const mid = (b.p0 + b.p1) / 2;
    return { long: !!swept && mid >= swept.lo && mid < swept.start, short: !!swept && mid <= swept.hi && mid > swept.start };
  };
  const [figRef, seen] = useSeen<HTMLElement>();

  return (
    <figure ref={figRef} className={`w-full ${seen ? "chart-in" : ""}`}>
      <div
        ref={ref}
        className="relative w-full touch-pan-y select-none rounded-lg"
        style={{ height }}
        tabIndex={0}
        role="group"
        aria-label={`${map.market} liquidation map${mode === "perps" ? "" : mode === "lending" ? " (lending debt)" : " (perps and lending)"}. Use the left and right arrow keys to read each price bin.`}
        onKeyDown={onKey}
        onBlur={() => setHover(null)}
        onPointerMove={(e) => pick(e.clientX, e.currentTarget.getBoundingClientRect())}
        onPointerDown={(e) => pick(e.clientX, e.currentTarget.getBoundingClientRect())}
        onPointerLeave={(e) => e.pointerType === "mouse" && setHover(null)}
      >
        <svg width={W} height={height} role="img" aria-label={`${map.market} liquidation map: position size by liquidation price, mark ${fmtPrice(mark)}`}>
          <defs>
            <linearGradient id={`${gid}-l`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="var(--long)" stopOpacity="1" />
              <stop offset="1" stopColor="var(--long)" stopOpacity="0.55" />
            </linearGradient>
            <linearGradient id={`${gid}-s`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="var(--short)" stopOpacity="1" />
              <stop offset="1" stopColor="var(--short)" stopOpacity="0.55" />
            </linearGradient>
            {showLend && (
              <>
                <linearGradient id={`${gid}-d`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stopColor="var(--lend-down)" stopOpacity="1" />
                  <stop offset="1" stopColor="var(--lend-down)" stopOpacity="0.55" />
                </linearGradient>
                <linearGradient id={`${gid}-u`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stopColor="var(--lend-up)" stopOpacity="1" />
                  <stop offset="1" stopColor="var(--lend-up)" stopOpacity="0.55" />
                </linearGradient>
              </>
            )}
          </defs>

          {/* y grid */}
          {grid.map((v) => (
            <g key={v}>
              <line x1={PAD.l} x2={W - PAD.r} y1={y(v)} y2={y(v)} stroke="var(--grid)" />
              {!compact && !small && (
                <text x={PAD.l - 8} y={y(v) + 4} fontSize={11} textAnchor="end" fill="var(--faint)" className="num">
                  {fmtUsd(v, { compact: true })}
                </text>
              )}
            </g>
          ))}

          {/* ±5% / ±10% move bands */}
          {bands.map((b) => (
            <g key={b}>
              <rect x={x(c0 * (1 - b))} y={PAD.t} width={x(c0 * (1 + b)) - x(c0 * (1 - b))} height={base - PAD.t} fill="var(--text)" opacity={0.022} />
              {[-b, b].map((s) => (
                <g key={s}>
                  <line x1={x(c0 * (1 + s))} x2={x(c0 * (1 + s))} y1={PAD.t} y2={base} stroke="var(--border-strong)" strokeDasharray="2 4" />
                  {!compact && (W >= 520 || b === 0.1) && (
                    <text x={x(c0 * (1 + s))} y={PAD.t - 6} fontSize={10} textAnchor="middle" fill="var(--faint)" className="num">
                      {pct(s).replace(".0", "")}
                    </text>
                  )}
                </g>
              ))}
            </g>
          ))}

          {/* replay: the stretch of price the path has covered, each side in its colour */}
          {swept && (
            <g aria-hidden data-testid="replay-swept">
              {swept.lo < swept.start && (
                <rect x={x(Math.max(lo, swept.lo))} y={PAD.t} width={Math.max(0, x(Math.min(hi, swept.start)) - x(Math.max(lo, swept.lo)))} height={base - PAD.t} fill="var(--long)" opacity={0.08} />
              )}
              {swept.hi > swept.start && (
                <rect x={x(Math.max(lo, swept.start))} y={PAD.t} width={Math.max(0, x(Math.min(hi, swept.hi)) - x(Math.max(lo, swept.start)))} height={base - PAD.t} fill="var(--short)" opacity={0.08} />
              )}
              <line x1={x(swept.start)} x2={x(swept.start)} y1={PAD.t} y2={base} stroke="var(--muted)" strokeWidth={1.25} strokeDasharray="2 3" />
            </g>
          )}

          {/* lending behind the perps bars ("both"): translucent steps with a top edge */}
          {mode === "both" && (
            <g aria-hidden>
              {bins.map((b, i) => {
                const bx = x(Math.max(b.p0, lo));
                const bw = Math.max(1, x(Math.min(b.p1, hi)) - bx);
                const dim = active && hover !== i ? 0.6 : 1;
                const cx = crossed(b, mark);
                return (
                  <g key={`l${b.p0}`} opacity={dim}>
                    {b.down > 0 && (
                      <g opacity={cx.down ? FADE : 1}>
                        <rect x={bx} y={y(b.down)} width={bw} height={Math.max(1, base - y(b.down))} fill="var(--lend-down)" opacity={0.34} />
                        <line x1={bx} x2={bx + bw} y1={y(b.down)} y2={y(b.down)} stroke="var(--lend-down)" strokeWidth={1.5} />
                        {b.down > maxY && <path d={`M${bx + bw / 2 - 4} ${PAD.t + 5}l4 -6l4 6z`} fill="var(--lend-down)" />}
                      </g>
                    )}
                    {b.up > 0 && (
                      <g opacity={cx.up ? FADE : 1}>
                        <rect x={bx} y={y(b.up)} width={bw} height={Math.max(1, base - y(b.up))} fill="var(--lend-up)" opacity={0.34} />
                        <line x1={bx} x2={bx + bw} y1={y(b.up)} y2={y(b.up)} stroke="var(--lend-up)" strokeWidth={1.5} />
                        {b.up > maxY && <path d={`M${bx + bw / 2 - 4} ${PAD.t + 5}l4 -6l4 6z`} fill="var(--lend-up)" />}
                      </g>
                    )}
                  </g>
                );
              })}
            </g>
          )}

          {/* bars */}
          {/* M14 map grow: bars rise in a wave outward from the mark. One transform per band of bars (not per bar);
              the wave starts when the chart is first on screen and again when market / series / window change. */}
          <g>
            {WAVE.map((k) => (
              <g key={k} className="bars-wave" style={{ animationDelay: `${k * 70}ms` }}>
                {bins.map((b, i) => {
                  if (bandOf(b) !== k) return null;
              const bx = x(Math.max(b.p0, lo));
              const bw = Math.max(1, x(Math.min(b.p1, hi)) - bx - (plotW / bins.length > 5 ? 1.5 : 0.75));
              const dim = active && hover !== i ? 0.45 : 1;
              const r = Math.min(2, bw / 2);
              const cx = crossed(b, mark);
              return (
                <g key={b.p0} opacity={dim}>
                  {showPerps && b.long > 0 && <rect x={bx} y={y(b.long)} width={bw} height={Math.max(1, base - y(b.long))} rx={r} fill={`url(#${gid}-l)`} opacity={gone(b).long ? FADE : 1} />}
                  {showPerps && b.short > 0 && <rect x={bx} y={y(b.short)} width={bw} height={Math.max(1, base - y(b.short))} rx={r} fill={`url(#${gid}-s)`} opacity={gone(b).short ? FADE : 1} />}
                  {mode === "lending" && b.down > 0 && <rect x={bx} y={y(b.down)} width={bw} height={Math.max(1, base - y(b.down))} rx={r} fill={`url(#${gid}-d)`} opacity={cx.down ? FADE : 1} />}
                  {mode === "lending" && b.up > 0 && <rect x={bx} y={y(b.up)} width={bw} height={Math.max(1, base - y(b.up))} rx={r} fill={`url(#${gid}-u)`} opacity={cx.up ? FADE : 1} />}
                </g>
              );
            })}
              </g>
            ))}
          </g>

          {/* baseline + price axis */}
          <line x1={PAD.l} x2={W - PAD.r} y1={base} y2={base} stroke="var(--border-strong)" />
          {ticks.map((t, i) => (
            <text
              key={i}
              x={x(t)}
              y={height - 8}
              fontSize={11}
              className="num"
              fill={t === c0 ? "var(--text)" : "var(--muted)"}
              textAnchor={i === 0 ? "start" : i === ticks.length - 1 ? "end" : "middle"}
            >
              {fmtPrice(t)}
            </text>
          ))}

          {/* extra markers */}
          {markers.filter((m) => m.price > lo && m.price < hi).map((m) => (
            <g key={m.label}>
              <line x1={x(m.price)} x2={x(m.price)} y1={PAD.t} y2={base} stroke="var(--liquidated)" strokeWidth={2} />
              <text x={x(m.price)} y={PAD.t - 6} fontSize={10} textAnchor="middle" fill="var(--text)" className="num">{m.label}</text>
            </g>
          ))}

          {/* mark */}
          <line x1={x(mark)} x2={x(mark)} y1={PAD.t - 4} y2={base} stroke="var(--mark)" strokeWidth={1.25} strokeDasharray="4 3" />
          <g transform={`translate(${Math.max(PAD.l + 46, Math.min(W - PAD.r - 46, x(mark)))}, ${PAD.t - 16})`}>
            <rect x={-46} y={-11} width={92} height={20} rx={6} fill="var(--text)" />
            <text y={3} fontSize={11} fontWeight={600} textAnchor="middle" fill="var(--bg)" className="num">
              {fmtPrice(mark)}
            </text>
          </g>

          {/* hover crosshair */}
          {active && <line x1={ax} x2={ax} y1={PAD.t} y2={base} stroke="var(--text)" strokeOpacity={0.5} />}
        </svg>

        {active && (
          <div
            className="pointer-events-none absolute z-10 w-48 rounded-lg bg-raised p-2.5 text-[13px] shadow-[var(--elev-3)]"
            style={{ left: tipLeft, top: PAD.t + 4 }}
            role="status"
          >
            <div className="num font-semibold">
              {fmtPrice(active.p0)} – {fmtPrice(active.p1)}
            </div>
            <div className="num text-faint">{pct((active.p0 + active.p1) / 2 / mark - 1)} from mark</div>
            {swept && (gone(active).long || gone(active).short) && <div className="text-faint">Liquidated on the way</div>}
            {showPerps && (
              <>
                <div className="mt-1.5 flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-muted">
                    <i className="h-2 w-2 rounded-sm bg-long" /> {showLend ? "Perps longs" : "Longs"}
                  </span>
                  <span className="num font-medium">
                    {fmtUsd(active.long, { compact: true })} <span className="text-faint">· {active.longN}</span>
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-muted">
                    <i className="h-2 w-2 rounded-sm bg-short" /> {showLend ? "Perps shorts" : "Shorts"}
                  </span>
                  <span className="num font-medium">
                    {fmtUsd(active.short, { compact: true })} <span className="text-faint">· {active.shortN}</span>
                  </span>
                </div>
              </>
            )}
            {showLend && (
              <>
                <div className={`${showPerps ? "" : "mt-1.5 "}flex items-center justify-between gap-2`}>
                  <span className="flex items-center gap-1.5 text-muted">
                    <i className="h-2 w-2 rounded-sm bg-lend-down" /> Lending ↓{active.down > 0 && crossed(active, mark).down ? " (passed)" : ""}
                  </span>
                  <span className="num font-medium">
                    {fmtUsd(active.down, { compact: true })} <span className="text-faint">· {active.downN}</span>
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-muted">
                    <i className="h-2 w-2 rounded-sm bg-lend-up" /> Lending ↑{active.up > 0 && crossed(active, mark).up ? " (passed)" : ""}
                  </span>
                  <span className="num font-medium">
                    {fmtUsd(active.up, { compact: true })} <span className="text-faint">· {active.upN}</span>
                  </span>
                </div>
              </>
            )}
          </div>
        )}
      </div>
      {/* Legend. Compact (cockpit card, hero): the short names only; the full wording stays for screen readers. */}
      <figcaption className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-muted">
        {showPerps && (
          <>
            <span className="flex items-center gap-1.5">
              <i className="h-2.5 w-2.5 rounded-sm bg-long" /> <span className="text-ink">{showLend ? "Perps longs" : "Longs"}</span>{" "}
              <span className={compact ? "sr-only" : undefined}>liquidated if price falls</span>
            </span>
            <span className="flex items-center gap-1.5">
              <i className="h-2.5 w-2.5 rounded-sm bg-short" /> <span className="text-ink">{showLend ? "Perps shorts" : "Shorts"}</span>{" "}
              <span className={compact ? "sr-only" : undefined}>liquidated if price rises</span>
            </span>
          </>
        )}
        {showLend && (
          <>
            <span className="flex items-center gap-1.5">
              <i className="h-2.5 w-2.5 rounded-sm bg-lend-down" /> <span className="text-ink">Lending debt</span>{" "}
              <span className={compact ? "sr-only" : undefined}>liquidated if SOL falls</span>
            </span>
            <span className="flex items-center gap-1.5">
              <i className="h-2.5 w-2.5 rounded-sm bg-lend-up" /> <span className="text-ink">Lending debt</span>{" "}
              <span className={compact ? "sr-only" : undefined}>liquidated if SOL rises</span>
            </span>
          </>
        )}
        {(anyCrossed || swept || !compact) && (
          <span className="num sm:ml-auto">
            {[
              anyCrossed ? "faded = already passed" : null,
              swept ? "faded = liquidated on the way" : null,
              compact ? null : clipped ? `▲ clipped at ${fmtUsd(maxY, { compact: true })} (tallest ${fmtUsd(lendPeak, { compact: true })})` : `tallest bar ${fmtUsd(peak, { compact: true })}`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        )}
      </figcaption>
    </figure>
  );
}

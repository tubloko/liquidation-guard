"use client";
// Hand-written SVG histogram, drawn 1:1 in CSS px (measured width) so labels stay readable on a phone.
// x = liquidation price, bar = position size liquidating in that price bin. Longs sit below the mark (liquidated
// when price falls), shorts above it. Linear y-axis from zero. Hover / touch / arrow keys give exact values.
// The visible window is mark ± `windowPct`; the mark line follows live prices without refetching the map.
import { useMemo, useState } from "react";
import type { MarketMap } from "@/lib/data/mapSchema";
import { fmtPrice, fmtUsd } from "@/lib/format";
import { niceMax, rebin, type Bin } from "@/components/ui/bins";
import { useWidth } from "@/components/ui/hooks";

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
}

const pct = (f: number) => `${f > 0 ? "+" : f < 0 ? "−" : ""}${(Math.abs(f) * 100).toFixed(1)}%`;

export default function LiquidationHistogram({ map, mark, windowPct = 0.25, height = 320, compact = false, markers = [] }: Props) {
  const [ref, W] = useWidth<HTMLDivElement>(800);
  const [hover, setHover] = useState<number | null>(null);
  const small = W < 520;
  const PAD = { l: compact || small ? 4 : 52, r: 4, t: 30, b: 26 };
  const lo = mark * (1 - windowPct);
  const hi = mark * (1 + windowPct);
  const plotW = W - PAD.l - PAD.r;
  const base = height - PAD.b;
  const bins = useMemo(() => rebin(map, lo, hi, plotW, small ? 3 : 4), [map, lo, hi, plotW, small]);
  const peak = Math.max(0, ...bins.map((b) => Math.max(b.long, b.short)));
  const nice = niceMax(peak);
  const maxY = Math.max(1, peak * 1.06);
  const grid = [0.25, 0.5, 0.75, 1].map((k) => k * nice).filter((v) => v <= maxY);
  const x = (p: number) => PAD.l + ((p - lo) / (hi - lo)) * plotW;
  const y = (v: number) => base - (v / maxY) * (base - PAD.t);
  const ticks = (small ? [-1, 0, 1] : [-1, -0.5, 0, 0.5, 1]).map((k) => mark * (1 + k * windowPct));
  const bands = [0.05, 0.1].filter((b) => b < windowPct);
  const active: Bin | null = hover !== null ? bins[hover] ?? null : null;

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

  return (
    <figure className="w-full">
      <div
        ref={ref}
        className="relative w-full select-none rounded-lg"
        style={{ height, touchAction: "pan-y" }}
        tabIndex={0}
        role="group"
        aria-label={`${map.market} liquidation map. Use the left and right arrow keys to read each price bin.`}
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
              <rect x={x(mark * (1 - b))} y={PAD.t} width={x(mark * (1 + b)) - x(mark * (1 - b))} height={base - PAD.t} fill="var(--text)" opacity={0.022} />
              {[-b, b].map((s) => (
                <g key={s}>
                  <line x1={x(mark * (1 + s))} x2={x(mark * (1 + s))} y1={PAD.t} y2={base} stroke="var(--border-strong)" strokeDasharray="2 4" />
                  {!compact && (W >= 520 || b === 0.1) && (
                    <text x={x(mark * (1 + s))} y={PAD.t - 6} fontSize={10} textAnchor="middle" fill="var(--faint)" className="num">
                      {pct(s).replace(".0", "")}
                    </text>
                  )}
                </g>
              ))}
            </g>
          ))}

          {/* bars */}
          <g className="bars-grow">
            {bins.map((b, i) => {
              const bx = x(Math.max(b.p0, lo));
              const bw = Math.max(1, x(Math.min(b.p1, hi)) - bx - (plotW / bins.length > 5 ? 1.5 : 0.75));
              const dim = active && hover !== i ? 0.45 : 1;
              const r = Math.min(2, bw / 2);
              return (
                <g key={b.p0} opacity={dim}>
                  {b.long > 0 && <rect x={bx} y={y(b.long)} width={bw} height={Math.max(1, base - y(b.long))} rx={r} fill={`url(#${gid}-l)`} />}
                  {b.short > 0 && <rect x={bx} y={y(b.short)} width={bw} height={Math.max(1, base - y(b.short))} rx={r} fill={`url(#${gid}-s)`} />}
                </g>
              );
            })}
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
              fill={t === mark ? "var(--text)" : "var(--muted)"}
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
            className="pointer-events-none absolute z-10 w-48 rounded-lg border border-line-strong bg-raised p-2.5 text-xs shadow-xl"
            style={{ left: tipLeft, top: PAD.t + 4 }}
            role="status"
          >
            <div className="num font-semibold">
              {fmtPrice(active.p0)} – {fmtPrice(active.p1)}
            </div>
            <div className="num text-faint">{pct((active.p0 + active.p1) / 2 / mark - 1)} from mark</div>
            <div className="mt-1.5 flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-muted">
                <i className="h-2 w-2 rounded-sm bg-long" /> Longs
              </span>
              <span className="num font-medium">
                {fmtUsd(active.long, { compact: true })} <span className="text-faint">· {active.longN}</span>
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-muted">
                <i className="h-2 w-2 rounded-sm bg-short" /> Shorts
              </span>
              <span className="num font-medium">
                {fmtUsd(active.short, { compact: true })} <span className="text-faint">· {active.shortN}</span>
              </span>
            </div>
          </div>
        )}
      </div>
      <figcaption className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
        <span className="flex items-center gap-1.5">
          <i className="h-2.5 w-2.5 rounded-sm bg-long" /> Longs <span className="text-faint">liquidated if price falls</span>
        </span>
        <span className="flex items-center gap-1.5">
          <i className="h-2.5 w-2.5 rounded-sm bg-short" /> Shorts <span className="text-faint">liquidated if price rises</span>
        </span>
        {!compact && <span className="num text-faint sm:ml-auto">tallest bar {fmtUsd(peak, { compact: true })} · linear scale</span>}
      </figcaption>
    </figure>
  );
}

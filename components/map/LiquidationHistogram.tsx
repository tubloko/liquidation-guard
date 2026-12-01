"use client";
// Hand-written SVG histogram: x = liquidation price, bars = position size liquidating in that bucket.
// Longs (liquidate when price falls) and shorts (when it rises) drawn in their own colours; mark = vertical line.
// The visible window is mark ± `windowPct`; the mark line moves with live prices without refetching the map.
import { useMemo } from "react";
import type { MarketMap } from "@/lib/data/mapSchema";
import { fmtPrice, fmtUsd } from "@/lib/format";

const W = 800;
const H = 260;
const PAD = { l: 8, r: 8, t: 12, b: 28 };

export default function LiquidationHistogram({ map, mark, windowPct = 0.25 }: { map: MarketMap; mark: number; windowPct?: number }) {
  const lo = mark * (1 - windowPct);
  const hi = mark * (1 + windowPct);
  const bars = useMemo(
    () =>
      map.buckets
        .map(([i, lu, , su]) => ({ p0: map.start + i * map.step, p1: map.start + (i + 1) * map.step, long: lu, short: su }))
        .filter((b) => b.p1 > lo && b.p0 < hi),
    [map, lo, hi],
  );
  const maxY = Math.max(1, ...bars.map((b) => Math.max(b.long, b.short)));
  const x = (p: number) => PAD.l + ((p - lo) / (hi - lo)) * (W - PAD.l - PAD.r);
  const y = (v: number) => PAD.t + (1 - v / maxY) * (H - PAD.t - PAD.b);
  const ticks = [-windowPct, -windowPct / 2, 0, windowPct / 2, windowPct].map((f) => mark * (1 + f));

  return (
    <figure className="w-full">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={`${map.market} liquidation map`}>
        {bars.map((b) => {
          const bx = x(Math.max(b.p0, lo));
          const bw = Math.max(1, x(Math.min(b.p1, hi)) - bx - 0.5);
          return (
            <g key={b.p0}>
              {b.long > 0 && (
                <rect x={bx} y={y(b.long)} width={bw} height={y(0) - y(b.long)} fill="var(--long)" opacity={0.85}>
                  <title>{`Longs liquidating at ${fmtPrice(b.p0)}–${fmtPrice(b.p1)}: ${fmtUsd(b.long, { compact: true })}`}</title>
                </rect>
              )}
              {b.short > 0 && (
                <rect x={bx} y={y(b.short)} width={bw} height={y(0) - y(b.short)} fill="var(--short)" opacity={0.85}>
                  <title>{`Shorts liquidating at ${fmtPrice(b.p0)}–${fmtPrice(b.p1)}: ${fmtUsd(b.short, { compact: true })}`}</title>
                </rect>
              )}
            </g>
          );
        })}
        <line x1={PAD.l} x2={W - PAD.r} y1={y(0)} y2={y(0)} stroke="var(--border)" />
        <line x1={x(mark)} x2={x(mark)} y1={PAD.t - 6} y2={y(0)} stroke="var(--mark)" strokeDasharray="4 3" />
        <text x={x(mark) + 4} y={PAD.t + 4} fontSize={12} fill="var(--mark)">
          mark {fmtPrice(mark)}
        </text>
        {ticks.map((t, i) => (
          <text key={i} x={x(t)} y={H - 8} fontSize={11} fill="var(--muted)" textAnchor={i === 0 ? "start" : i === ticks.length - 1 ? "end" : "middle"}>
            {fmtPrice(t)}
          </text>
        ))}
      </svg>
      <figcaption className="mt-1 flex flex-wrap gap-4 text-xs text-[var(--muted)]">
        <span>
          <span className="mr-1 inline-block h-2 w-3 align-middle" style={{ background: "var(--long)" }} />
          longs (liquidate if price falls)
        </span>
        <span>
          <span className="mr-1 inline-block h-2 w-3 align-middle" style={{ background: "var(--short)" }} />
          shorts (liquidate if price rises)
        </span>
        <span>tallest bar {fmtUsd(maxY, { compact: true })}</span>
      </figcaption>
    </figure>
  );
}

"use client";
// B5 what-if price slider. Drag the underlying price: every position's PnL, margin buffer, distance and status update
// locally (pure math, no network on drag); markers show where each position is liquidated; the Jupiter market map says
// how much real open interest liquidates between the slider and your liquidation price.
// Keyboard: the slider is a native range input (arrows = 0.1%, PageUp/PageDown = 10% of range, Home/End).
import { memo, useEffect, useMemo, useState } from "react";
import type { MarketMap } from "@/lib/data/mapSchema";
import {
  cascade, evaluate, firstToDie, liqMove, liquidationOrder, mapBetween, sliderRange, type WhatIfPosition,
} from "@/lib/risk-core/whatIf";
import { fmtPct, fmtPrice, fmtUsd } from "@/lib/format";

const STEP = 0.001;
const signedPct = (f: number) => `${f > 0 ? "+" : f < 0 ? "−" : ""}${(Math.abs(f) * 100).toFixed(1)}%`;

interface Props {
  positions: WhatIfPosition[];
  maps: Partial<Record<string, MarketMap>>;
  /** Jupiter marks by market (reference price of a tab when present). */
  marks: Partial<Record<string, number>>;
}

function WhatIfPanel({ positions, maps, marks }: Props) {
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
    <section aria-labelledby="whatif-h" className="flex flex-col gap-3 rounded border border-[var(--border)] p-3 sm:p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="whatif-h" className="text-lg font-semibold">What if the price moves?</h2>
        {markets.length > 1 && (
          <div role="tablist" aria-label="Market" className="flex gap-1">
            {markets.map((m) => (
              <button
                key={m}
                role="tab"
                aria-selected={m === active}
                className={`rounded border px-3 py-1 text-sm ${m === active ? "border-[var(--accent)] font-semibold" : "border-[var(--border)]"}`}
                onClick={() => setMarket(m)}
              >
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
      />
    </section>
  );
}
export default memo(WhatIfPanel);

function MarketSlider({ market, positions, map, refMark }: { market: string; positions: WhatIfPosition[]; map: MarketMap | null; refMark: number }) {
  const [move, setMove] = useState(0);
  const range = useMemo(() => sliderRange(positions), [positions]);
  useEffect(() => setMove((m) => Math.max(-range, Math.min(range, m))), [range]);
  const price = refMark * (1 + move);
  const results = useMemo(() => positions.map((p) => ({ p, r: evaluate(p, move) })), [positions, move]);
  const dead = useMemo(() => liquidationOrder(positions, move), [positions, move]);
  const down = useMemo(() => firstToDie(positions, "down"), [positions]);
  const up = useMemo(() => firstToDie(positions, "up"), [positions]);
  const focus = move > 0 ? up ?? down : down ?? up;
  const jupMark = positions.find((p) => p.venue === "jupiter")?.mark ?? refMark;
  const overlay = useMemo(() => {
    if (!map) return null;
    const here = jupMark * (1 + move);
    const casc = move === 0 ? null : cascade(map, jupMark, here);
    let between: { usd: number; n: number; liq: number; beyond: boolean; side: "long" | "short" } | null = null;
    if (focus) {
      const liqJ = jupMark * (1 + focus.move);
      const beyond = focus.move < 0 ? here <= liqJ : here >= liqJ;
      const s = beyond ? mapBetween(map, focus.p.side, jupMark, liqJ) : mapBetween(map, focus.p.side, here, liqJ);
      between = { ...s, liq: liqJ, beyond, side: focus.p.side };
    }
    return { casc, between };
  }, [map, jupMark, move, focus]);

  // Snap outward to the step grid so a jump lands at or just past the liquidation price (never just short of it).
  const jump = (m: number) => setMove(Math.max(-range, Math.min(range, Number(((m < 0 ? Math.floor(m / STEP) : Math.ceil(m / STEP)) * STEP).toFixed(4)))));
  const anyDead = dead.length > 0;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <div className="num text-2xl font-semibold">{fmtPrice(price)}</div>
        <div className="num text-sm text-[var(--muted)]">
          {market} {move === 0 ? "at the current mark" : `${signedPct(move)} from the mark ${fmtPrice(refMark)}`}
        </div>
      </div>

      <Strip positions={positions} map={map} refMark={refMark} jupMark={jupMark} range={range} move={move} onPick={jump} />

      <div className="flex flex-col gap-2">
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
          onChange={(e) => setMove(Number(e.target.value))}
          aria-valuetext={`${market} ${fmtPrice(price)}, ${signedPct(move)} from mark`}
          className="w-full accent-[var(--accent)]"
          style={{ touchAction: "none" }}
        />
        <div className="num flex justify-between text-xs text-[var(--muted)]">
          <span>{signedPct(-range)}</span>
          <span>mark</span>
          <span>{signedPct(range)}</span>
        </div>
        <div className="flex flex-wrap gap-2 text-sm">
          {down && (
            <button className="rounded border border-[var(--border)] px-2 py-1 hover:bg-[var(--surface)]" onClick={() => jump(down.move)}>
              ↓ Jump to first liquidation ({signedPct(down.move)})
            </button>
          )}
          {up && (
            <button className="rounded border border-[var(--border)] px-2 py-1 hover:bg-[var(--surface)]" onClick={() => jump(up.move)}>
              ↑ Jump to first liquidation ({signedPct(up.move)})
            </button>
          )}
          <button className="rounded border border-[var(--border)] px-2 py-1 hover:bg-[var(--surface)]" onClick={() => setMove(0)} disabled={move === 0}>
            Reset to mark
          </button>
        </div>
      </div>

      <div aria-live="polite" className="flex flex-col gap-1 text-sm">
        {focus && (
          <p data-state="liquidated" className="font-medium">
            <span className="state-text">
              You are liquidated at {fmtPrice(focus.p.mark * (1 + focus.move))} ({signedPct(focus.move)})
            </span>{" "}
            <span className="font-normal text-[var(--muted)]">— {focus.p.label}</span>
          </p>
        )}
        {!focus && <p className="text-[var(--muted)]">No price in this market liquidates these positions on its own.</p>}
        {anyDead && (
          <p data-state="liquidated">
            <span className="state-text font-semibold">At {fmtPrice(price)}: {dead.length} of {positions.length} liquidated</span>
            <span className="text-[var(--muted)]"> — order: {dead.map((p) => p.label).join(" → ")}</span>
          </p>
        )}
        {overlay?.between && (
          <p>
            {overlay.between.beyond ? (
              <>
                Between the mark and your liquidation price, <b className="num">{fmtUsd(overlay.between.usd, { compact: true })}</b> of Jupiter{" "}
                {overlay.between.side}s ({overlay.between.n} positions) is liquidated with you.
              </>
            ) : (
              <>
                <b className="num">{fmtUsd(overlay.between.usd, { compact: true })}</b> of real Jupiter {overlay.between.side} open interest (
                {overlay.between.n} positions) liquidates between here and your liquidation price {fmtPrice(overlay.between.liq)}.
              </>
            )}
          </p>
        )}
        {overlay?.casc && overlay.casc.sum.usd > 0 && (
          <p className="text-[var(--muted)]">
            Moving the price here liquidates {fmtUsd(overlay.casc.sum.usd, { compact: true })} of Jupiter {overlay.casc.side}s ({overlay.casc.sum.n} positions)
            in the market snapshot.
          </p>
        )}
        {!map && positions.some((p) => p.venue === "jupiter") && <p className="text-[var(--muted)]">Market map not loaded: no open-interest overlay.</p>}
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[520px] border-collapse text-sm">
          <thead>
            <tr className="border-b border-[var(--border)] text-left text-xs text-[var(--muted)]">
              <th className="py-1 pr-2 font-medium">Position</th>
              <th className="py-1 pr-2 text-right font-medium">Price</th>
              <th className="py-1 pr-2 text-right font-medium">PnL</th>
              <th className="py-1 pr-2 text-right font-medium" title="Equity above the liquidation threshold">Margin buffer</th>
              <th className="py-1 pr-2 text-right font-medium">Liq. price</th>
              <th className="py-1 text-right font-medium">Distance</th>
            </tr>
          </thead>
          <tbody>
            {results.map(({ p, r }) => (
              <tr key={p.id} data-state={r.state} className="border-b border-[var(--border)]">
                <td className="py-1 pr-2">
                  <span className="state-dot mr-2 inline-block h-2 w-2 rounded-full" aria-hidden />
                  {p.label}
                  {r.liquidated && <span className="state-text ml-2 text-xs font-semibold">LIQUIDATED</span>}
                </td>
                <td className="num py-1 pr-2 text-right">{fmtPrice(r.price)}</td>
                <td className="num py-1 pr-2 text-right">{fmtUsd(r.pnlUsd, { sign: true })}</td>
                <td className="num py-1 pr-2 text-right">{fmtUsd(r.bufferUsd, { sign: true })}</td>
                <td className="num py-1 pr-2 text-right">{p.liq === null ? "none" : fmtPrice(p.liq)}</td>
                <td className="num state-text py-1 text-right font-semibold">{r.liquidated ? "—" : fmtPct(r.distance)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-[var(--muted)]">
        Each position is evaluated at its own venue&apos;s mark moved by the same %. Jupiter: PnL after close and borrow fees; liquidation when
        equity reaches size/max leverage + fees. Phoenix: other markets in the subaccount are held at their current mark. Liquidation
        prices themselves drift slowly as borrow fees / funding accrue.
      </p>
    </div>
  );
}

const W = 800, H = 120, PAD = 6;

/** Static layer (map bars, liquidation markers) memoised per market; only the slider line moves on drag. */
function Strip({ positions, map, refMark, jupMark, range, move, onPick }: {
  positions: WhatIfPosition[]; map: MarketMap | null; refMark: number; jupMark: number; range: number; move: number; onPick: (m: number) => void;
}) {
  const x = (m: number) => PAD + ((m + range) / (2 * range)) * (W - 2 * PAD);
  const bars = useMemo(() => {
    if (!map) return [];
    const out: { x0: number; w: number; long: number; short: number }[] = [];
    for (const [i, lu, , su] of map.buckets) {
      const m0 = (map.start + i * map.step) / jupMark - 1, m1 = (map.start + (i + 1) * map.step) / jupMark - 1;
      if (m1 < -range || m0 > range) continue;
      const a = x(Math.max(m0, -range)), b = x(Math.min(m1, range));
      out.push({ x0: a, w: Math.max(1, b - a - 0.3), long: lu, short: su });
    }
    return out;
  }, [map, jupMark, range]);
  const maxY = Math.max(1, ...bars.map((b) => Math.max(b.long, b.short)));
  const base = H - 22;
  const y = (v: number) => base - (v / maxY) * (base - 8);
  const markers = positions.map((p) => ({ p, m: liqMove(p) })).filter((q) => q.m !== null && Math.abs(q.m!) <= range) as { p: WhatIfPosition; m: number }[];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full select-none" role="img" aria-label={`Liquidation map around ${fmtPrice(refMark)} with your liquidation prices`}>
      <g>
        {bars.map((b) => (
          <g key={b.x0}>
            {b.long > 0 && <rect x={b.x0} y={y(b.long)} width={b.w} height={base - y(b.long)} fill="var(--long)" opacity={0.35} />}
            {b.short > 0 && <rect x={b.x0} y={y(b.short)} width={b.w} height={base - y(b.short)} fill="var(--short)" opacity={0.35} />}
          </g>
        ))}
      </g>
      <rect
        x={Math.min(x(0), x(move))}
        y={4}
        width={Math.abs(x(move) - x(0))}
        height={base - 4}
        fill={move < 0 ? "var(--long)" : "var(--short)"}
        opacity={0.08}
      />
      <line x1={x(0)} x2={x(0)} y1={2} y2={base} stroke="var(--muted)" strokeDasharray="3 3" />
      <text x={x(0)} y={H - 6} fontSize={11} textAnchor="middle" fill="var(--muted)">mark</text>
      {markers.map(({ p, m }) => (
        <g key={p.id} onClick={() => onPick(m)} style={{ cursor: "pointer" }}>
          <line x1={x(m)} x2={x(m)} y1={2} y2={base} stroke="var(--liquidated)" strokeWidth={2} />
          <text x={x(m)} y={H - 6} fontSize={11} textAnchor="middle" fill="var(--liquidated)">
            {fmtPrice(p.liq)}
          </text>
          <title>{`${p.label}: liquidated at ${fmtPrice(p.liq)} (${signedPct(m)})`}</title>
        </g>
      ))}
      <line x1={x(move)} x2={x(move)} y1={0} y2={base} stroke="var(--accent)" strokeWidth={3} />
      <line x1={PAD} x2={W - PAD} y1={base} y2={base} stroke="var(--border)" />
    </svg>
  );
}

// B5: what-if slider math against the liquidation formulas (Jupiter fixtures, Phoenix fixtures, synthetic map).
import { describe, expect, it } from "vitest";
import { buildJupiterWallet } from "../src/jupiter/positions.ts";
import { parseTraderState } from "../src/phoenix/trader.ts";
import {
  cascade, distanceAt, evaluate, firstToDie, isLiquidatedAt, liqMove, liquidationOrder, mapBetween, sliderRange,
  whatIfFromJupiter, whatIfFromPhoenix, baseSymbol, type WhatIfPosition,
} from "../src/risk-core/whatIf.ts";
import type { MarketMap } from "../src/map/schema.ts";
import { fixtureData, jupiterFixtures, readFixture } from "./helpers.ts";

const jupPositions = jupiterFixtures().flatMap((f) => buildJupiterWallet(f.owner, f.slot, fixtureData(f), f.nowSec).positions);

describe("Jupiter what-if vs the exact liquidation price", () => {
  it("has fixture positions on both sides", () => {
    expect(jupPositions.some((p) => p.side === "long")).toBe(true);
    expect(jupPositions.some((p) => p.side === "short")).toBe(true);
  });
  for (const p of jupPositions) {
    it(`${p.market} ${p.side} ${p.pubkey.slice(0, 6)}: buffer = 0 at liq, liquidated exactly from liq on, PnL formula`, () => {
      const mark = p.entryPrice * 1.01;
      const w = whatIfFromJupiter(p, mark);
      const atLiq = evaluate(w, p.liquidationPrice / mark - 1);
      // Margin buffer is zero at the liquidation price (bigint liq is floor-rounded to 1e-6, so allow that).
      expect(Math.abs(atLiq.bufferUsd)).toBeLessThan(Math.max(1e-3, (p.sizeUsd / p.entryPrice) * 2e-6) + 1e-6);
      // Boundary: exactly at liq = liquidated; a hair on the safe side = not.
      expect(isLiquidatedAt(p.side, p.liquidationPrice, p.liquidationPrice)).toBe(true);
      const safeSide = p.side === "long" ? p.liquidationPrice * (1 + 1e-9) : p.liquidationPrice * (1 - 1e-9);
      expect(isLiquidatedAt(p.side, p.liquidationPrice, safeSide)).toBe(false);
      // Beyond liq the buffer is negative, on the safe side positive.
      const beyond = evaluate(w, (p.side === "long" ? p.liquidationPrice * 0.99 : p.liquidationPrice * 1.01) / mark - 1);
      expect(beyond.liquidated).toBe(true);
      expect(beyond.bufferUsd).toBeLessThan(0);
      expect(beyond.state).toBe("liquidated");
      const atMark = evaluate(w, 0);
      expect(atMark.price).toBeCloseTo(mark, 9);
      const sign = p.side === "long" ? 1 : -1;
      expect(atMark.pnlUsd).toBeCloseTo((p.sizeUsd * sign * (mark - p.entryPrice)) / p.entryPrice - p.closeFeeUsd - p.borrowFeeUsd, 6);
      expect(atMark.distance).toBeCloseTo(distanceAt(p.side, mark, p.liquidationPrice)!, 12);
      // PnL is linear: +1% move adds size*1%*sign*mark/entry.
      const d = evaluate(w, 0.01).pnlUsd - atMark.pnlUsd;
      expect(d).toBeCloseTo((sign * p.sizeUsd * mark * 0.01) / p.entryPrice, 6);
    });
  }
});

describe("Phoenix what-if vs the closed form", () => {
  const states = [0, 1, 2, 3].map((i) => readFixture("phoenix", `trader-state-${i}.json`));
  const ps = states.flatMap((s) => parseTraderState(s, s.authority).positions);
  it("buffer crosses zero at the local closed-form liquidation price", () => {
    let checked = 0;
    for (const p of ps) {
      const w = whatIfFromPhoenix(p);
      if (!w || p.liquidationPriceLocalUsd === null) continue;
      const local = { ...w, liq: p.liquidationPriceLocalUsd };
      const r = evaluate(local, p.liquidationPriceLocalUsd / w.mark - 1);
      expect(Math.abs(r.bufferUsd)).toBeLessThan(1e-6 * Math.max(1, p.notionalUsd));
      const inside = evaluate(local, (p.side === "long" ? p.liquidationPriceLocalUsd * 1.01 : p.liquidationPriceLocalUsd * 0.99) / w.mark - 1);
      expect(inside.bufferUsd).toBeGreaterThan(0);
      expect(r.pnlUsd).toBeCloseTo(p.mathInputs.q * (r.price - p.mathInputs.entry), 6);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });
  it("normalises symbols", () => {
    expect(baseSymbol("SOL-PERP")).toBe("SOL");
    expect(baseSymbol("sol")).toBe("SOL");
    expect(baseSymbol("BTC")).toBe("BTC");
  });
});

const mk = (o: Partial<WhatIfPosition> & Pick<WhatIfPosition, "id" | "side" | "liq">): WhatIfPosition => ({
  venue: "jupiter", underlying: "SOL", label: o.id, sizeUsd: 1000, entry: 100, mark: 100,
  model: { kind: "jupiter", collateralUsd: 100, maxLossUsd: 10, feesUsd: 0 }, ...o,
});

describe("ordering, range and map overlay", () => {
  const ps = [mk({ id: "L85", side: "long", liq: 85 }), mk({ id: "L92", side: "long", liq: 92 }), mk({ id: "S120", side: "short", liq: 120 }), mk({ id: "none", side: "long", liq: null })];
  it("death order follows the price path from the mark", () => {
    expect(liquidationOrder(ps, -0.1).map((p) => p.id)).toEqual(["L92"]);
    expect(liquidationOrder(ps, -0.2).map((p) => p.id)).toEqual(["L92", "L85"]);
    expect(liquidationOrder(ps, 0.2).map((p) => p.id)).toEqual(["S120"]);
    expect(liquidationOrder(ps, 0)).toEqual([]);
  });
  it("first to die in each direction", () => {
    expect(firstToDie(ps, "down")!.p.id).toBe("L92");
    expect(firstToDie(ps, "down")!.move).toBeCloseTo(-0.08);
    expect(firstToDie(ps, "up")!.p.id).toBe("S120");
    expect(liqMove(ps[3])).toBeNull();
  });
  it("slider range covers every liquidation with headroom, within [20%, 90%]", () => {
    expect(sliderRange(ps)).toBeCloseTo(0.25);
    expect(sliderRange([mk({ id: "x", side: "long", liq: 99 })])).toBe(0.2);
    expect(sliderRange([mk({ id: "x", side: "long", liq: 1 })])).toBe(0.9);
  });
  it("no-liquidation-price positions are never liquidated", () => {
    expect(evaluate(ps[3], -0.9).liquidated).toBe(false);
    expect(evaluate(ps[3], -0.9).state).toBe("safe");
  });
  const map: MarketMap = {
    schema: 1, market: "SOL", generatedAt: "", slot: 0, mark: 100, start: 80, step: 1, nBuckets: 40, scannedAccounts: 0,
    // bucket i covers [80+i, 81+i): mid 80.5+i
    buckets: [[5, 1000, 2, 0, 0], [10, 500, 1, 0, 0], [12, 0, 0, 0, 0], [25, 0, 0, 700, 3], [30, 0, 0, 300, 1]],
    overflow: { below: { longUsd: 0, longN: 0, shortUsd: 0, shortN: 0 }, above: { longUsd: 0, longN: 0, shortUsd: 0, shortN: 0 } },
    totals: { long: { usd: 1500, n: 3, collateralUsd: 0 }, short: { usd: 1000, n: 4, collateralUsd: 0 } },
  };
  it("mapBetween sums one side between two prices in either order", () => {
    expect(mapBetween(map, "long", 85, 95)).toEqual({ usd: 1500, n: 3 });
    expect(mapBetween(map, "long", 95, 85)).toEqual({ usd: 1500, n: 3 });
    expect(mapBetween(map, "long", 88, 95)).toEqual({ usd: 500, n: 1 });
    expect(mapBetween(map, "short", 100, 110)).toEqual({ usd: 700, n: 3 });
  });
  it("cascade: longs when the price falls, shorts when it rises", () => {
    expect(cascade(map, 100, 90)).toEqual({ side: "long", sum: { usd: 500, n: 1 } });
    expect(cascade(map, 100, 84)).toEqual({ side: "long", sum: { usd: 1500, n: 3 } });
    expect(cascade(map, 100, 120)).toEqual({ side: "short", sum: { usd: 1000, n: 4 } });
  });
});

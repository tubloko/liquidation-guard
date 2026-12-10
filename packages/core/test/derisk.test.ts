// De-risk options (src/risk-core/derisk.ts): the amount each action needs for a target distance, its fee and the
// liquidation price after, per venue. Jupiter positions are the recorded wallet fixtures (marks placed near their
// liquidation price); Hyperliquid, lending and Phoenix states are synthetic.
import { describe, expect, it } from "vitest";
import { fixtureData, jupiterFixtures } from "./helpers.ts";
import { buildJupiterWallet } from "../src/jupiter/positions.ts";
import { MIN_REDUCE_USD, REDUCE_MAX_FRACTION } from "../src/tx/constants.ts";
import { distanceToLiq, liquidationPrice, previewAdd, previewReduce } from "../src/risk-core/jupiterMath.ts";
import { afterAdd, afterReduce, distanceOf, type HlPos } from "../src/hyperliquid/act/math.ts";
import { metrics, type KState, type WeightedLeg } from "../src/kamino/math.ts";
import { liquidationPrice as phoenixLiq, type PositionMarginInputs } from "../src/risk-core/phoenixMath.ts";
import { atSolMove, hyperliquidAdd, hyperliquidReduce, jupiterAdd, jupiterReduce, lendingOptions, lendingState, phoenixAdd, priceAtDistance } from "../src/risk-core/derisk.ts";

// ---- Jupiter Perps -----------------------------------------------------------------------------------------------------
const DECIMALS: Record<string, number> = { SOL: 9, USDC: 6, USDT: 6 };
const jup = jupiterFixtures().flatMap((f) => {
  const w = buildJupiterWallet(f.owner, f.slot, fixtureData(f), f.nowSec);
  return w.positions
    .filter((p) => p.core && DECIMALS[p.collateral] !== undefined && w.custodies[p.market] && w.custodies[p.collateral])
    .map((p) => {
      const s = { core: p.core!, custody: w.custodies[p.market]!, collateralCustody: w.custodies[p.collateral]! };
      const liq = Number(liquidationPrice(s.core, s.custody, s.collateralCustody, { nowSec: BigInt(f.nowSec) }).liquidationPrice) / 1e6;
      // A mark 4 % from the liquidation price: inside every target used below.
      const mark = p.side === "long" ? liq / 0.96 : liq / 1.04;
      const collateralPrice = p.collateral === "SOL" ? (p.market === "SOL" ? mark : 150) : 1;
      return { p, s, mark, nowSec: f.nowSec, o: { mark, collateralPrice, decimals: DECIMALS[p.collateral], nowSec: f.nowSec } };
    });
});

describe("Jupiter Perps", () => {
  it("has recorded positions with exact inputs to plan on", () => expect(jup.length).toBeGreaterThanOrEqual(5));

  it("add collateral: the amount reaches the target and a hair less does not; the figures are previewAdd's", () => {
    for (const { p, s, o } of jup) {
      for (const target of [0.1, 0.2]) {
        const a = jupiterAdd(s, target, o)!;
        expect(a, `${p.pubkey} ${target}`).toBeTruthy();
        const pv = previewAdd(s, a.units!, o.decimals, o.collateralPrice, o.mark, o.nowSec);
        expect(a.after).toBe(pv.distAfter);
        expect(a.liqAfter).toBe(pv.liqAfter);
        expect(a.usd).toBe(pv.addedUsd);
        expect(pv.distAfter).toBeGreaterThanOrEqual(target - 1e-6);
        // minimal: 0.1 % less collateral misses the target
        const less = (a.units! * 999n) / 1000n;
        expect(previewAdd(s, less, o.decimals, o.collateralPrice, o.mark, o.nowSec).distAfter).toBeLessThan(target);
        expect(a.feeUsd).toBeNull();
      }
    }
  });

  it("reduce: the smallest whole-percent share that reaches the target, with previewReduce's fee and price", () => {
    let seen = 0;
    for (const { p, s, o } of jup) {
      const r = jupiterReduce(s, 0.1, o);
      if (!r) continue;
      seen++;
      expect(r.amount).toBeGreaterThan(0);
      expect(r.amount).toBeLessThanOrEqual(REDUCE_MAX_FRACTION);
      const delta = (s.core.sizeUsd * BigInt(Math.round(r.amount * 100))) / 100n;
      expect(delta).toBeGreaterThanOrEqual(MIN_REDUCE_USD);
      const pv = previewReduce(s, delta, o.mark, o.nowSec);
      expect([r.after, r.liqAfter, r.feeUsd, r.usd]).toEqual([pv.distAfter, pv.liqAfter, pv.feeUsd, Number(delta) / 1e6]);
      expect(pv.distAfter).toBeGreaterThanOrEqual(0.1);
      if (r.amount > 0.01) {
        const prev = (s.core.sizeUsd * BigInt(Math.round(r.amount * 100) - 1)) / 100n;
        expect(previewReduce(s, prev, o.mark, o.nowSec).distAfter, p.pubkey).toBeLessThan(0.1);
      }
    }
    expect(seen).toBeGreaterThan(0);
  });

  it("nothing when the position is already beyond the target", () => {
    for (const { s, o } of jup) {
      const far = { ...o, mark: s.core.side === "long" ? o.mark * 3 : o.mark / 3 };
      const liq = Number(liquidationPrice(s.core, s.custody, s.collateralCustody, { nowSec: BigInt(o.nowSec) }).liquidationPrice) / 1e6;
      if (distanceToLiq(s.core.side, far.mark, liq) < 0.3) continue;
      expect(jupiterAdd(s, 0.2, far)).toBeNull();
      expect(jupiterReduce(s, 0.2, far)).toBeNull();
    }
  });

  it("the target price sits on the side away from the mark", () => {
    expect(priceAtDistance("long", 100, 0.1)).toBeCloseTo(90, 12);
    expect(priceAtDistance("short", 100, 0.1)).toBeCloseTo(110, 12);
  });
});

// ---- Hyperliquid ------------------------------------------------------------------------------------------------------
describe("Hyperliquid", () => {
  const cross: HlPos = { side: "long", size: 10, mark: 100, liq: 95, l: 0.02, margin: "cross" };
  const iso: HlPos = { ...cross, margin: "isolated" };
  const short: HlPos = { side: "short", size: 4, mark: 2000, liq: 2080, l: 0.0125, margin: "cross" };

  it("add margin: cents rounded up, afterAdd's price, reaches the target", () => {
    for (const p of [cross, iso, short]) {
      const a = hyperliquidAdd(p, 0.1)!;
      expect(a.usd * 100).toBe(Math.round(a.usd * 100));
      const after = afterAdd(p, a.usd);
      expect([a.liqAfter, a.after]).toEqual([after.liq, after.distance]);
      expect(after.distance!).toBeGreaterThanOrEqual(0.1 - 1e-12);
      expect(afterAdd(p, a.usd - 0.02).distance!).toBeLessThan(0.1);
    }
  });

  it("reduce (cross): coins rounded up to the lot, afterReduce at the fee, reaches the target; isolated: none", () => {
    for (const p of [cross, short]) {
      const r = hyperliquidReduce(p, 0.1, 0.00045, 2)!;
      expect(Math.round(r.amount * 100)).toBeCloseTo(r.amount * 100, 9);
      const after = afterReduce(p, r.amount, 0.00045);
      expect([r.liqAfter, r.after]).toEqual([after.liq, after.distance]);
      expect(after.distance!).toBeGreaterThanOrEqual(0.1 - 1e-12);
      expect(r.feeUsd).toBeCloseTo(0.00045 * p.mark * r.amount, 12);
      expect(afterReduce(p, r.amount - 0.01, 0.00045).distance!).toBeLessThan(0.1);
    }
    expect(hyperliquidReduce(iso, 0.1, 0.00045, 2)).toBeNull();
  });

  it("nothing past the target or without a liquidation price", () => {
    expect(distanceOf(cross.side, cross.mark, cross.liq)).toBeCloseTo(0.05, 12);
    expect(hyperliquidAdd(cross, 0.04)).toBeNull();
    expect(hyperliquidReduce(cross, 0.04, 0.00045, 2)).toBeNull();
    expect(hyperliquidAdd({ ...cross, liq: null }, 0.1)).toBeNull();
  });
});

// ---- lending ----------------------------------------------------------------------------------------------------------
const leg = (reserve: string, symbol: string, amount: number, price: number, weight: number, sol: boolean, decimals = 6): WeightedLeg => ({ reserve, mint: reserve, symbol, decimals, price, weight, amount, sol });

describe("lending (Kamino / marginfi rule)", () => {
  // 10 SOL at $150 (threshold 0.8) against 1,000 USDC: liquidated if SOL falls to $125 (16.7 % away).
  const down: KState = { collateral: [leg("sol", "SOL", 10, 150, 0.8, true, 9)], debt: [leg("usdc", "USDC", 1000, 1, 1, false)], solPrice: 150 };
  // 3,000 USDC (0.85) against 15 SOL borrowed: liquidated if SOL rises.
  const up: KState = { collateral: [leg("usdc", "USDC", 3000, 1, 0.85, false)], debt: [leg("sol", "SOL", 15, 150, 1, true, 9)], solPrice: 150 };
  // JitoSOL against SOL: no SOL trigger, the health buffer binds.
  const loop: KState = { collateral: [leg("jito", "JitoSOL", 100, 160, 0.9, true, 9)], debt: [leg("sol", "SOL", 90, 150, 1, true, 9)], solPrice: 150 };

  it("SOL-triggered: repay and deposit each bring the SOL distance to the target, rounded up to base units", () => {
    for (const [s, kind] of [[down, "sol-down"], [up, "sol-up"]] as const) {
      expect(metrics(s).distance!).toBeLessThan(0.2);
      const opts = lendingOptions(s, 0.2, kind);
      expect(opts.map((o) => o.kind).sort()).toEqual(["add", "repay"]);
      for (const o of opts) {
        expect(o.after!).toBeGreaterThanOrEqual(0.2 - 1e-9);
        expect(o.after!).toBeLessThan(0.2 + 1e-4);
        expect(o.units).toBe(BigInt(Math.round(o.amount * 10 ** o.leg!.decimals)));
        expect(o.liqAfter!).toBeCloseTo(kind === "sol-down" ? 150 * (1 - o.after!) : 150 * (1 + o.after!), 6);
        expect(o.usd).toBeCloseTo(o.amount * (o.leg!.reserve === "sol" ? 150 : 1), 9);
      }
    }
  });

  it("buffer rows: the health buffer target itself", () => {
    const opts = lendingOptions(loop, 0.1, "buffer");
    expect(metrics(loop).buffer!).toBeLessThan(0.1);
    for (const o of opts) {
      expect(o.after!).toBeGreaterThanOrEqual(0.1 - 1e-9);
      expect(o.after!).toBeLessThan(0.1 + 1e-6);
    }
  });

  it("leaves out an option that cannot reach the target, and everything past it", () => {
    // Two debt legs: repaying all 600 USDC leaves 400 USDT, more than 10 SOL x $45 x 0.8 at a 70 % SOL drop.
    const two: KState = { ...down, debt: [leg("usdc", "USDC", 600, 1, 1, false), leg("usdt", "USDT", 400, 1, 1, false)] };
    expect(lendingOptions(two, 0.7, "sol-down").map((o) => o.kind)).toEqual(["add"]);
    expect(lendingOptions(down, 0.1, "sol-down")).toEqual([]);
    expect(atSolMove(down, 0.5).collateral[0].price).toBe(75);
    expect(atSolMove(down, 0.5).debt[0].price).toBe(1);
  });

  it("a one-leg row without kept weights (Jupiter Lend) is weighted by its own sums", () => {
    const e = { collSol: 1200, collOther: 0, debtSol: 0, debtOther: 1010, debtUsd: 1000, collateralUsd: 1500 };
    const s = lendingState({ exposure: e, collateral: [{ mint: "m1", symbol: "SOL", amount: 10, usd: 1500, sol: true }], debt: [{ mint: "m2", symbol: "USDC", amount: 1000, usd: 1000, sol: false }], solPrice: 150 })!;
    const m = metrics(s);
    expect(m.weightedCollateral).toBeCloseTo(1200, 9);
    expect(m.weightedDebt).toBeCloseTo(1010, 9);
    expect(lendingState({ exposure: e, collateral: [], debt: [], solPrice: 150 })).toBeNull();
  });
});

// ---- Phoenix ----------------------------------------------------------------------------------------------------------
describe("Phoenix (numbers only)", () => {
  it("collateral to add moves the closed-form liquidation price to the target", () => {
    const long: PositionMarginInputs = { q: 100, entry: 150, m: 0.02, collateralOther: 1600, maintenanceOther: 50, upnlFactor: 1 };
    const liq = phoenixLiq(long)!;
    const mark = liq / 0.95;
    const a = phoenixAdd(long, "long", mark, 0.15)!;
    expect(a.after!).toBeGreaterThanOrEqual(0.15 - 1e-9);
    expect(a.after!).toBeLessThan(0.15 + 1e-4);
    const short: PositionMarginInputs = { q: -100, entry: 150, m: 0.02, collateralOther: 1600, maintenanceOther: 0, upnlFactor: 0.8 };
    const sl = phoenixLiq(short)!;
    const b = phoenixAdd(short, "short", sl / 1.05, 0.15)!;
    expect(b.after!).toBeGreaterThanOrEqual(0.15 - 1e-9);
    expect(phoenixAdd(long, "long", liq / 0.5, 0.15)).toBeNull();
  });
});

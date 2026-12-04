// The one place where a lending position becomes a SOL liquidation price. Pure; unit-tested.
//
// Each protocol reduces a borrower to four USD sums at its own current prices:
//   collSol / collOther: collateral counted by the liquidation rule (Kamino: value x liquidation threshold,
//                        marginfi: value x maintenance asset weight, Jupiter Lend: value x liquidation threshold),
//                        split into legs that move with SOL and legs that do not;
//   debtSol / debtOther: debt counted by the rule (Kamino: x borrow factor, marginfi: x maintenance liability weight),
//                        split the same way.
// A SOL price move by factor k scales every "Sol" leg by k and leaves the others (SOL_GROUP in ./groups.ts: SOL and
// liquid-staking tokens move together; everything else is held at its current price). The position is liquidatable
// when weighted debt >= weighted collateral, i.e. f(k) = (collSol - debtSol) k + (collOther - debtOther) <= 0.
//   f(1) <= 0                 -> "now": already past the threshold at current prices (not drawn; counted apart)
//   collSol > debtSol, root>0 -> "down": liquidated if SOL falls to price * k*,   k* = (debtOther - collOther) / (collSol - debtSol)
//   collSol < debtSol         -> "up":   liquidated if SOL rises to price * k*,   same root, > 1
//   otherwise                 -> "none": no SOL price alone liquidates it (hedged loop, or debt covered by non-SOL collateral)

export interface Exposure {
  collSol: number;
  collOther: number;
  debtSol: number;
  debtOther: number;
  /** Unweighted debt at current prices (USD): the size the map draws. */
  debtUsd: number;
  /** Unweighted collateral at current prices (USD). */
  collateralUsd: number;
  /** A leg in a token whose price only partly follows SOL (JLP; ./groups.ts PARTLY_SOL): the position cannot be placed
   *  on the SOL axis, so the aggregation counts it apart and does not draw it. */
  partlySolLeg?: boolean;
}

export type SolLiquidation =
  | { kind: "down"; k: number; liq: number }
  | { kind: "up"; k: number; liq: number }
  | { kind: "now" }
  | { kind: "none" };

export const emptyExposure = (): Exposure => ({ collSol: 0, collOther: 0, debtSol: 0, debtOther: 0, debtUsd: 0, collateralUsd: 0 });

/** Relative size under which SOL exposure counts as hedged (collSol ~ debtSol): 1e-6 of the position's weighted size. */
const NEUTRAL_EPS = 1e-6;

export function solLiquidation(e: Exposure, solPrice: number): SolLiquidation {
  const a = e.collSol - e.debtSol;
  const b = e.collOther - e.debtOther;
  const scale = e.collSol + e.collOther + e.debtSol + e.debtOther;
  if (!(e.debtSol + e.debtOther > 0) || !(solPrice > 0) || !Number.isFinite(scale)) return { kind: "none" };
  if (a + b <= 0) return { kind: "now" };
  if (Math.abs(a) <= NEUTRAL_EPS * scale) return { kind: "none" };
  const k = -b / a;
  if (a > 0) return k > 0 ? { kind: "down", k, liq: solPrice * k } : { kind: "none" };
  return { kind: "up", k, liq: solPrice * k };
}

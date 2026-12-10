// What a repay or a deposit does to a Kamino obligation, with the same rule and prices as the Borrow positions card
// (src/lending/kamino.ts, src/lending/exposure.ts). Pure; unit-tested.
//
//   C = Σ deposit value × liquidation threshold      D = Σ borrow value × borrow factor   (elevation group: the group's
//   threshold, borrow factor 1)                       buffer = 1 − D / C   (0 = liquidatable)
//   repay a tokens of debt leg j:   D' = D − a · p_j · w_j    → a = (D − (1 − t) C) / (p_j w_j)   for target buffer t
//   deposit a tokens of leg i:      C' = C + a · p_i · w_i    → a = (D / (1 − t) − C) / (p_i w_i)
// The new SOL liquidation price is solved on the changed legs exactly as for the row (exposure.ts solLiquidation).
import { emptyExposure, solLiquidation, type Exposure } from "../lending/exposure.ts";

export interface WeightedLeg {
  reserve: string;
  mint: string;
  symbol: string;
  decimals: number;
  /** USD per whole token (the reserve's Scope price). */
  price: number;
  /** Liquidation threshold (collateral) or borrow factor (debt), elevation group applied. */
  weight: number;
  /** Whole tokens. */
  amount: number;
  /** Moves with SOL (SOL and liquid-staking tokens). */
  sol: boolean;
  /** Only partly follows SOL (JLP): no SOL liquidation price is drawn. */
  partlySol?: boolean;
}

export interface KState {
  collateral: WeightedLeg[];
  debt: WeightedLeg[];
  /** The SOL price the SOL legs are valued at (null: not known). */
  solPrice: number | null;
}

export interface KMetrics {
  /** Weighted collateral (C) and weighted debt (D), USD. */
  weightedCollateral: number;
  weightedDebt: number;
  collateralUsd: number;
  debtUsd: number;
  health: number | null;
  buffer: number | null;
  /** SOL price that liquidates it and the move to it (null when no SOL price alone does). */
  liqPrice: number | null;
  distance: number | null;
  direction: "down" | "up" | null;
}

export function exposureOf(s: KState): Exposure {
  const e = emptyExposure();
  for (const l of s.collateral) {
    const v = l.amount * l.price;
    e.collateralUsd += v;
    if (l.partlySol) e.partlySolLeg = true;
    if (l.sol) e.collSol += v * l.weight;
    else e.collOther += v * l.weight;
  }
  for (const l of s.debt) {
    const v = l.amount * l.price;
    e.debtUsd += v;
    if (l.partlySol) e.partlySolLeg = true;
    if (l.sol) e.debtSol += v * l.weight;
    else e.debtOther += v * l.weight;
  }
  return e;
}

export function metrics(s: KState): KMetrics {
  const e = exposureOf(s);
  const C = e.collSol + e.collOther;
  const D = e.debtSol + e.debtOther;
  const health = D > 0 ? C / D : null;
  const buffer = health !== null ? 1 - 1 / health : null;
  let liqPrice: number | null = null, distance: number | null = null, direction: KMetrics["direction"] = null;
  if (D > 0 && !e.partlySolLeg && s.solPrice && s.solPrice > 0 && (e.collSol > 0 || e.debtSol > 0)) {
    const r = solLiquidation(e, s.solPrice);
    if (r.kind === "down" || r.kind === "up") {
      liqPrice = r.liq;
      direction = r.kind;
      distance = r.kind === "down" ? 1 - r.k : r.k - 1;
    } else if (r.kind === "now") distance = 0;
  }
  return { weightedCollateral: C, weightedDebt: D, collateralUsd: e.collateralUsd, debtUsd: e.debtUsd, health, buffer, liqPrice, distance, direction };
}

const change = (legs: WeightedLeg[], reserve: string, delta: number) => {
  if (!legs.some((l) => l.reserve === reserve)) throw new Error("no such leg");
  return legs.map((l) => (l.reserve === reserve ? { ...l, amount: Math.max(0, l.amount + delta) } : l)).filter((l) => l.amount > 0);
};

/** State after repaying `tokens` (whole tokens) of the debt in `reserve` (capped at the debt). */
export const afterRepay = (s: KState, reserve: string, tokens: number): KState => ({ ...s, debt: change(s.debt, reserve, -tokens) });
/** State after depositing `tokens` (whole tokens) into the collateral leg in `reserve`. */
export const afterDeposit = (s: KState, reserve: string, tokens: number): KState => ({ ...s, collateral: change(s.collateral, reserve, tokens) });

export interface ToTarget {
  /** Whole tokens needed (0 when already at or above the target). */
  tokens: number;
  usd: number;
  /** Repay only: even repaying all of this leg does not reach the target. */
  short?: boolean;
}

/** Tokens of debt leg `reserve` to repay for buffer `target` (0..1), capped at the leg's debt. */
export function repayForBuffer(s: KState, reserve: string, target: number): ToTarget {
  const leg = s.debt.find((l) => l.reserve === reserve);
  if (!leg) throw new Error("no such debt leg");
  if (!(target >= 0 && target < 1)) throw new Error("target buffer must be in [0, 1)");
  const m = metrics(s);
  const need = (m.weightedDebt - (1 - target) * m.weightedCollateral) / (leg.price * leg.weight);
  if (!(need > 0)) return { tokens: 0, usd: 0 };
  if (need >= leg.amount) return { tokens: leg.amount, usd: leg.amount * leg.price, short: need > leg.amount * (1 + 1e-9) };
  return { tokens: need, usd: need * leg.price };
}

/** Tokens of collateral leg `reserve` to deposit for buffer `target` (0..1). */
export function depositForBuffer(s: KState, reserve: string, target: number): ToTarget {
  const leg = s.collateral.find((l) => l.reserve === reserve);
  if (!leg) throw new Error("no such collateral leg");
  if (!(target >= 0 && target < 1)) throw new Error("target buffer must be in [0, 1)");
  if (!(leg.weight > 0)) return { tokens: Infinity, usd: Infinity };
  const m = metrics(s);
  const need = (m.weightedDebt / (1 - target) - m.weightedCollateral) / (leg.price * leg.weight);
  return need > 0 ? { tokens: need, usd: need * leg.price } : { tokens: 0, usd: 0 };
}

/** Whole tokens -> base units, rounded up (an amount that reaches the target, never one that falls short). */
export function toBaseUnitsCeil(tokens: number, decimals: number): bigint {
  if (!(tokens > 0) || !Number.isFinite(tokens)) return 0n;
  const [i, f = ""] = tokens.toFixed(Math.min(decimals, 20)).split(".");
  const v = BigInt(i) * 10n ** BigInt(decimals) + BigInt((f + "0".repeat(decimals)).slice(0, decimals) || "0");
  return v + 1n;
}

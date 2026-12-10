// What it takes to bring a position back to a target distance (or health buffer), per action its venue offers: the
// amount, the fee where there is one, and the liquidation price after. Pure. Every "after" figure comes from the same
// function the venue's action preview uses for that amount, so an option and the preview it opens agree:
//
//   Jupiter Perps  add collateral  collateralForTargetLiq -> collateral tokens, rounded UP to base units -> previewAdd
//                  reduce          fractionForDistance (1 % steps, at most REDUCE_MAX_FRACTION) -> previewReduce
//   Hyperliquid    add margin      addForDistance, rounded up to the cent (the sheet's "To x%" chip) -> afterAdd
//                  reduce (cross)  reduceForDistance, rounded up to the market's lot -> afterReduce
//   Kamino, marginfi (and Jupiter Lend, numbers only)  repay the largest debt leg / deposit into the largest collateral
//                  leg (the sheet's default legs). SOL-triggered rows: solvent at SOL x (1 -/+ target), i.e.
//                  repayForBuffer / depositForBuffer at buffer 0 on the state with the SOL legs at that price; other
//                  rows: the health buffer target itself. Tokens rounded UP to base units -> afterRepay / afterDeposit.
//   Phoenix (numbers only)  add collateral to the subaccount: phoenixMath's closed form solved for the target price.
//
// Nothing here acts: an option is a number to show and an amount an action sheet can be opened with.
import type { PositionCore } from "../jupiter/layout.ts";
import { collateralForTargetLiq, fractionForDistance, previewAdd, previewReduce } from "./jupiterMath.ts";
import { MIN_REDUCE_USD, REDUCE_MAX_FRACTION } from "../tx/constants.ts";
import { addForDistance, afterAdd, afterReduce, reduceForDistance, type HlPos } from "../hyperliquid/act/math.ts";
import { afterDeposit, afterRepay, depositForBuffer, metrics, repayForBuffer, toBaseUnitsCeil, type KState, type ToTarget, type WeightedLeg } from "../kamino/math.ts";
import { liquidationPrice as phoenixLiq, type PositionMarginInputs } from "./phoenixMath.ts";
import type { Side } from "./types.ts";
import type { LendingPosition } from "../lending/wallet.ts";

export type DeRiskKind = "add" | "reduce" | "repay";

export interface DeRiskOption {
  kind: DeRiskKind;
  /** USD value of the action at current prices: collateral or margin added, size closed, debt repaid. */
  usd: number;
  /** What the action costs, USD (Jupiter reduce: close + impact + borrow fee due; Hyperliquid reduce: taker fee). */
  feeUsd: number | null;
  /** Liquidation price after (perps: the market; lending: SOL), null when no price alone liquidates it. */
  liqAfter: number | null;
  /** Distance after (lending rows without a SOL trigger: the health buffer after). */
  after: number | null;
  /** The amount in the venue's own unit: collateral tokens (Jupiter add, lending), share of the size 0..1 (Jupiter
   *  reduce), USD (Hyperliquid add), coins (Hyperliquid reduce), USD (Phoenix add). */
  amount: number;
  /** Base units of `amount` (token amounts only), what the sheet's field is filled with. */
  units?: bigint;
  /** Lending: the leg acted on. */
  leg?: Pick<WeightedLeg, "reserve" | "symbol" | "decimals">;
}

/** Liquidation price `target` away from `mark`, against the position. */
export const priceAtDistance = (side: Side, mark: number, target: number) => (side === "long" ? mark * (1 - target) : mark * (1 + target));

// ---- Jupiter Perps -----------------------------------------------------------------------------------------------------
type JupState = { core: PositionCore; custody: Parameters<typeof previewReduce>[0]["custody"]; collateralCustody: Parameters<typeof previewReduce>[0]["collateralCustody"] };

export interface JupiterInputs {
  mark: number;
  /** USD per collateral token (the SOL mark, 1 for stables). */
  collateralPrice: number;
  /** Collateral token decimals. */
  decimals: number;
  nowSec: number;
}

/** Collateral to add (tokens, rounded up to base units) for distance `target`; null when the distance is already there. */
export function jupiterAdd(s: JupState, target: number, o: JupiterInputs): DeRiskOption | null {
  if (!(o.mark > 0) || !(o.collateralPrice > 0)) return null;
  const t = priceAtDistance(s.core.side, o.mark, target);
  // The liquidation price to reach, rounded to the safe side of the target (x1e6).
  const tX6 = BigInt(s.core.side === "long" ? Math.floor(t * 1e6) : Math.ceil(t * 1e6));
  if (tX6 <= 0n) return null;
  const need = collateralForTargetLiq(s.core, s.custody, s.collateralCustody, tX6, { nowSec: BigInt(o.nowSec) });
  if (need <= 0n) return null;
  const units = toBaseUnitsCeil(Number(need) / 1e6 / o.collateralPrice, o.decimals);
  const p = previewAdd(s, units, o.decimals, o.collateralPrice, o.mark, o.nowSec);
  return { kind: "add", usd: p.addedUsd, feeUsd: null, liqAfter: p.liqAfter, after: p.distAfter, amount: Number(units) / 10 ** o.decimals, units };
}

/** Share of the size to close for distance `target` (1 % steps, the reduce sheet's own search); null when no share up
 *  to REDUCE_MAX_FRACTION reaches it, or it is already there. */
export function jupiterReduce(s: JupState, target: number, o: Pick<JupiterInputs, "mark" | "nowSec">): DeRiskOption | null {
  const share = fractionForDistance(s, target, o.mark, o.nowSec, REDUCE_MAX_FRACTION);
  if (share === null) return null;
  const delta = (s.core.sizeUsd * BigInt(Math.round(share * 100))) / 100n;
  if (delta < MIN_REDUCE_USD) return null;
  const p = previewReduce(s, delta, o.mark, o.nowSec);
  if (p.distBefore >= target) return null;
  return { kind: "reduce", usd: Number(delta) / 1e6, feeUsd: p.feeUsd, liqAfter: p.liqAfter, after: p.distAfter, amount: share };
}

// ---- Hyperliquid ------------------------------------------------------------------------------------------------------
/** Margin to add (USD, rounded up to the cent) for distance `target`; null without a liquidation price or when there. */
export function hyperliquidAdd(p: HlPos, target: number): DeRiskOption | null {
  const need = addForDistance(p, target);
  if (need === null || !(need > 0)) return null;
  const usd = Math.ceil(need * 100) / 100;
  const a = afterAdd(p, usd);
  return { kind: "add", usd, feeUsd: null, liqAfter: a.liq, after: a.distance, amount: usd };
}

/** Coins to close (rounded up to the lot of `szDecimals`) for distance `target` at taker rate `fee`. Cross margin only
 *  (reducing an isolated position barely moves its price); null when it takes the whole size or is already there. */
export function hyperliquidReduce(p: HlPos, target: number, fee: number, szDecimals?: number): DeRiskOption | null {
  const c = reduceForDistance(p, target, fee);
  if (c === null || !(c > 0) || c >= p.size) return null;
  const lot = szDecimals === undefined ? null : 10 ** szDecimals;
  const coins = lot === null ? c : Math.min(p.size, Math.ceil(c * lot - 1e-9) / lot);
  if (!(coins > 0) || coins >= p.size) return null;
  const a = afterReduce(p, coins, fee);
  return { kind: "reduce", usd: coins * p.mark, feeUsd: fee * p.mark * coins, liqAfter: a.liq, after: a.distance, amount: coins };
}

// ---- lending (Kamino, marginfi, Jupiter Lend) --------------------------------------------------------------------------
/** What the target measures: the SOL move to liquidation (SOL-triggered rows) or the health buffer (the others). */
export type LendingMetric = "sol-down" | "sol-up" | "buffer";

const largest = (ls: WeightedLeg[]) => [...ls].sort((a, b) => b.amount * b.price - a.amount * a.price)[0];

/** The state with every SOL leg at SOL x `m` (the protocol's rule applies unchanged: the weights do not move). */
export const atSolMove = (s: KState, m: number): KState => {
  const scale = (ls: WeightedLeg[]) => ls.map((l) => (l.sol ? { ...l, price: l.price * m } : l));
  return { collateral: scale(s.collateral), debt: scale(s.debt), solPrice: s.solPrice === null ? null : s.solPrice * m };
};

/**
 * Repay the largest debt leg and deposit into the largest collateral leg, each on its own, for `target`. An option that
 * cannot reach it (repaying all of the leg falls short; a collateral leg the rule counts at 0) is left out.
 */
export function lendingOptions(s: KState, target: number, metric: LendingMetric): DeRiskOption[] {
  if (!(target > 0 && target < 1)) return [];
  const shocked = metric === "buffer" ? s : atSolMove(s, metric === "sol-down" ? 1 - target : 1 + target);
  const t = metric === "buffer" ? target : 0;
  const out: DeRiskOption[] = [];
  const option = (kind: "repay" | "add", leg: WeightedLeg | undefined, need: (st: KState, r: string) => ToTarget) => {
    if (!leg) return;
    const n = need(shocked, leg.reserve);
    if (n.short || !(n.tokens > 0) || !Number.isFinite(n.tokens)) return;
    let units = toBaseUnitsCeil(n.tokens, leg.decimals);
    let tokens = Number(units) / 10 ** leg.decimals;
    if (kind === "repay" && tokens >= leg.amount) {
      // The whole leg: its debt in base units, rounded up (kamino/read.ts debtBaseUnits).
      units = BigInt(Math.ceil(leg.amount * 10 ** leg.decimals));
      tokens = Number(units) / 10 ** leg.decimals;
    }
    const m = metrics(kind === "repay" ? afterRepay(s, leg.reserve, tokens) : afterDeposit(s, leg.reserve, tokens));
    out.push({
      kind, usd: tokens * leg.price, feeUsd: null, liqAfter: m.liqPrice, after: metric === "buffer" ? m.buffer : m.distance, amount: tokens, units,
      leg: { reserve: leg.reserve, symbol: leg.symbol, decimals: leg.decimals },
    });
  };
  option("repay", largest(s.debt), (st, r) => repayForBuffer(st, r, t));
  option("add", largest(s.collateral), (st, r) => depositForBuffer(st, r, t));
  return out;
}

/**
 * The weighted state of a lending row: the protocol's own legs when the reader kept them (Kamino, marginfi); for a
 * position with one collateral and one debt leg (Jupiter Lend), the legs weighted by the row's own weighted sums.
 * null when neither applies (unpriced, several legs without weights).
 */
export function lendingState(p: Pick<LendingPosition, "weighted" | "exposure" | "collateral" | "debt" | "solPrice">): KState | null {
  if (p.weighted) return p.weighted;
  const e = p.exposure;
  if (!e || p.collateral.length !== 1 || p.debt.length !== 1) return null;
  const leg = (l: LendingPosition["debt"][number], weighted: number, side: string): WeightedLeg | null =>
    l.amount > 0 && l.usd > 0 ? { reserve: side, mint: l.mint, symbol: l.symbol, decimals: 6, price: l.usd / l.amount, weight: weighted / l.usd, amount: l.amount, sol: l.sol } : null;
  const c = leg(p.collateral[0], e.collSol + e.collOther, "collateral"), d = leg(p.debt[0], e.debtSol + e.debtOther, "debt");
  return c && d ? { collateral: [c], debt: [d], solPrice: p.solPrice } : null;
}

// ---- Phoenix (numbers only) --------------------------------------------------------------------------------------------
/** USD of collateral to add to the subaccount for distance `target` (other markets held where they are). */
export function phoenixAdd(i: PositionMarginInputs, side: Side, mark: number, target: number): DeRiskOption | null {
  if (!(mark > 0) || i.q === 0 || !(i.m > 0)) return null;
  const T = priceAtDistance(side, mark, target);
  const k = i.q * (T - i.entry) > 0 ? i.upnlFactor ?? 1 : 1;
  // Liquidatable <=> C + k q (P - E) < MM_other + m |q| P; at P = T the collateral C' that just holds:
  const need = T * (i.m * Math.abs(i.q) - k * i.q) + i.maintenanceOther + k * i.q * i.entry - i.collateralOther;
  if (!(need > 0) || !Number.isFinite(need)) return null;
  const usd = Math.ceil(need * 100) / 100;
  const liq = phoenixLiq({ ...i, collateralOther: i.collateralOther + usd });
  const after = liq === null ? null : side === "long" ? (mark - liq) / mark : (liq - mark) / mark;
  return { kind: "add", usd, feeUsd: null, liqAfter: liq, after, amount: usd };
}

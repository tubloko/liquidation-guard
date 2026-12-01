// Liquidation price / PnL for a Jupiter Perps position. Pure, bigint, USD and prices x1e6.
// Formula from the Jupiter-docs-linked reference (get-liquidation-price), with two corrections found and
// verified in spike SP1 (189/189 positions within $0.005 of perps-api.jup.ag):
//   1. the borrow fee is projected to "now" from the COLLATERAL custody;
//   2. the close fee includes the reference price-impact term ceil(size x 1e4 / tradeImpactFeeScalar) bps.
import type { Custody, PositionCore } from "../jupiter/layout";
import { BPS_POWER } from "../jupiter/constants";
import { borrowFeeUsd } from "./jupiterCarry";

const divCeil = (a: bigint, b: bigint) => (a % b === 0n ? a / b : a / b + 1n);
const abs = (a: bigint) => (a < 0n ? -a : a);

type PriceCustody = Pick<Custody, "pricing" | "decreasePositionBps">;
type RateCustody = Parameters<typeof borrowFeeUsd>[1];

export interface LiqOpts {
  /** Project the borrow fee to this unix time (seconds). Always pass it in the app. */
  nowSec?: bigint;
  /** What-if: add (positive) or remove (negative) collateral, USD x1e6. */
  collateralDeltaUsd?: bigint;
}
export interface LiqResult { liquidationPrice: bigint; closeFeeUsd: bigint; borrowFeeUsd: bigint; maxLossUsd: bigint; marginUsd: bigint }

export function closeFeeUsd(p: Pick<PositionCore, "sizeUsd">, custody: PriceCustody): bigint {
  const s = custody.pricing.tradeImpactFeeScalar;
  const impactBps = s > 0n ? divCeil(p.sizeUsd * BPS_POWER, s) : 0n;
  return (p.sizeUsd * (custody.decreasePositionBps + impactBps)) / BPS_POWER;
}

export function liquidationPrice(p: PositionCore, custody: PriceCustody, collateralCustody: RateCustody, o: LiqOpts = {}): LiqResult {
  if (p.sizeUsd === 0n) throw new Error("closed position");
  if (custody.pricing.maxLeverage === 0n) throw new Error("custody maxLeverage is 0");
  const close = closeFeeUsd(p, custody);
  const borrow = borrowFeeUsd(p, collateralCustody, o.nowSec);
  const maxLoss = (p.sizeUsd * BPS_POWER) / custody.pricing.maxLeverage + close + borrow;
  const margin = p.collateralUsd + (o.collateralDeltaUsd ?? 0n);
  const diff = (abs(maxLoss - margin) * p.price) / p.sizeUsd;
  let liq: bigint;
  if (p.side === "long") liq = maxLoss > margin ? p.price + diff : p.price - diff;
  else liq = maxLoss > margin ? p.price - diff : p.price + diff;
  return { liquidationPrice: liq < 0n ? 0n : liq, closeFeeUsd: close, borrowFeeUsd: borrow, maxLossUsd: maxLoss, marginUsd: margin };
}

/** PnL before fees at price `mark` (x1e6). */
export function pnlBeforeFeesUsd(p: Pick<PositionCore, "side" | "price" | "sizeUsd">, mark: bigint): bigint {
  const pnl = (p.sizeUsd * abs(mark - p.price)) / p.price;
  const profit = p.side === "long" ? mark > p.price : p.price > mark;
  return profit ? pnl : -pnl;
}

/** Fraction of the mark the price must move against the position to reach liquidation (>0 = safe). */
export function distanceToLiq(side: "long" | "short", mark: number, liq: number): number {
  return side === "long" ? (mark - liq) / mark : (liq - mark) / mark;
}

/** Collateral (USD x1e6) to add so the liquidation price moves to `targetLiq`. Inverse algebra; unverified on chain. */
export function collateralForTargetLiq(p: PositionCore, custody: PriceCustody, collateralCustody: RateCustody, targetLiq: bigint, o: LiqOpts = {}): bigint {
  const base = liquidationPrice(p, custody, collateralCustody, { ...o, collateralDeltaUsd: 0n });
  const move = ((p.side === "long" ? p.price - targetLiq : targetLiq - p.price) * p.sizeUsd) / p.price;
  return base.maxLossUsd + move - p.collateralUsd;
}

// Liquidation price / PnL for a Jupiter Perps position. Pure, bigint, USD and prices x1e6.
// Formula from the Jupiter-docs-linked reference (get-liquidation-price), with two corrections found and
// verified in spike SP1 (189/189 positions within $0.005 of perps-api.jup.ag):
//   1. the borrow fee is projected to "now" from the COLLATERAL custody;
//   2. the close fee includes the reference price-impact term ceil(size x 1e4 / tradeImpactFeeScalar) bps.
import type { Custody, PositionCore } from "../jupiter/layout.ts";
import { BPS_POWER } from "../jupiter/constants.ts";
import { borrowFeeUsd, projectedCumulativeInterest } from "./jupiterCarry.ts";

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

/** What crediting `amount` (token base units) of collateral at `tokenPriceUsd` does (≈: the keeper prices it at fill).
 *  The add-collateral sheet's live preview. */
export interface AddPreview {
  addedUsd: number;
  liqBefore: number;
  liqAfter: number;
  distBefore: number;
  distAfter: number;
  collateralAfterUsd: number;
  leverageAfter: number;
}

export function previewAdd(s: { core: PositionCore; custody: PriceCustody; collateralCustody: RateCustody }, amount: bigint, decimals: number, tokenPriceUsd: number, mark: number, nowSec: number): AddPreview {
  const addedUsd = (Number(amount) / 10 ** decimals) * tokenPriceUsd;
  const delta = BigInt(Math.floor(addedUsd * 1e6));
  const before = liquidationPrice(s.core, s.custody, s.collateralCustody, { nowSec: BigInt(nowSec) });
  const after = liquidationPrice(s.core, s.custody, s.collateralCustody, { nowSec: BigInt(nowSec), collateralDeltaUsd: delta });
  const lb = Number(before.liquidationPrice) / 1e6, la = Number(after.liquidationPrice) / 1e6;
  const collAfter = Number(s.core.collateralUsd + delta) / 1e6;
  return { addedUsd, liqBefore: lb, liqAfter: la, distBefore: distanceToLiq(s.core.side, mark, lb), distAfter: distanceToLiq(s.core.side, mark, la), collateralAfterUsd: collAfter, leverageAfter: Number(s.core.sizeUsd) / 1e6 / collAfter };
}

/** Collateral (USD x1e6) to add so the liquidation price moves to `targetLiq`. Inverse algebra; unverified on chain. */
export function collateralForTargetLiq(p: PositionCore, custody: PriceCustody, collateralCustody: RateCustody, targetLiq: bigint, o: LiqOpts = {}): bigint {
  const base = liquidationPrice(p, custody, collateralCustody, { ...o, collateralDeltaUsd: 0n });
  const move = ((p.side === "long" ? p.price - targetLiq : targetLiq - p.price) * p.sizeUsd) / p.price;
  return base.maxLossUsd + move - p.collateralUsd;
}

// ---- Reduce part of a position (docs/jupiter-partial-close.md) -------------------------------------------------------
// Settlement read from mainnet DecreasePositionEvents (21 executed requests, 2026-12-10) and checked against the
// keeper's own decreasePosition4 in simulation (the app's jupiter-reduce-sim script):
//   fee = close fee on the closed size (decreasePositionBps + price-impact bps, the same formula as closeFeeUsd)
//         + the outstanding borrow fee of the WHOLE position (paid now; the snapshot resets);
//   pnl = realised on the closed size only, at the execution price; the entry price does not change;
//   net = pnl - fee: paid out when >= 0 (collateral unchanged), taken from the collateral when < 0 (nothing paid out).
// With collateralUsdDelta = 0 the collateral stays in the smaller position, so leverage falls and the liquidation price
// moves away from the mark.
export interface ReducePreview {
  sizeAfterUsd: number;
  collateralAfterUsd: number;
  closeFeeUsd: number;
  impactFeeUsd: number;
  borrowFeeUsd: number;
  feeUsd: number;
  /** Realised PnL on the closed size at `mark`, before fees (negative = loss). */
  pnlUsd: number;
  /** USD paid out to the wallet (in the collateral token): max(0, pnl - fee). */
  receiveUsd: number;
  liqBefore: number;
  liqAfter: number;
  distBefore: number;
  distAfter: number;
  leverageBefore: number;
  leverageAfter: number;
}

type ReduceRateCustody = RateCustody & Parameters<typeof projectedCumulativeInterest>[0];

/** Exact (bigint) post-state of closing `sizeUsdDelta` (x1e6) at `markX6` (x1e6). Throws when the result is not a valid position. */
export function reduceAfter(p: PositionCore, custody: PriceCustody, collateralCustody: ReduceRateCustody, sizeUsdDelta: bigint, markX6: bigint, nowSec: bigint) {
  if (sizeUsdDelta <= 0n) throw new Error("size to close must be > 0");
  if (sizeUsdDelta >= p.sizeUsd) throw new Error("size to close must be smaller than the position");
  const close = closeFeeUsd({ sizeUsd: sizeUsdDelta }, custody);
  const s = custody.pricing.tradeImpactFeeScalar;
  const impactBps = s > 0n ? divCeil(sizeUsdDelta * BPS_POWER, s) : 0n;
  const impact = (sizeUsdDelta * impactBps) / BPS_POWER;
  const borrow = borrowFeeUsd(p, collateralCustody, nowSec);
  const fee = close + borrow;
  const pnl = pnlBeforeFeesUsd({ side: p.side, price: p.price, sizeUsd: sizeUsdDelta }, markX6);
  const net = pnl - fee;
  const collateralAfter = net >= 0n ? p.collateralUsd : p.collateralUsd + net;
  if (collateralAfter <= 0n) throw new Error("the loss and fees on the closed part exceed the collateral");
  // The program refuses a position left with more collateral than size (simulated: InvalidPositionState at 0.8x).
  if (collateralAfter > p.sizeUsd - sizeUsdDelta) throw new Error("the collateral would exceed the remaining size (leverage below 1x)");
  const core: PositionCore = {
    side: p.side, price: p.price, sizeUsd: p.sizeUsd - sizeUsdDelta, collateralUsd: collateralAfter,
    cumulativeInterestSnapshot: projectedCumulativeInterest(collateralCustody, nowSec),
  };
  return { core, closeFee: close, impactFee: impact, borrowFee: borrow, fee, pnl, receive: net > 0n ? net : 0n };
}

export function previewReduce(
  s: { core: PositionCore; custody: PriceCustody; collateralCustody: ReduceRateCustody },
  sizeUsdDelta: bigint, mark: number, nowSec: number,
): ReducePreview {
  const now = BigInt(nowSec), m6 = BigInt(Math.round(mark * 1e6));
  const a = reduceAfter(s.core, s.custody, s.collateralCustody, sizeUsdDelta, m6, now);
  const before = liquidationPrice(s.core, s.custody, s.collateralCustody, { nowSec: now });
  const after = liquidationPrice(a.core, s.custody, s.collateralCustody, { nowSec: now });
  const u = (x: bigint) => Number(x) / 1e6;
  const lb = u(before.liquidationPrice), la = u(after.liquidationPrice);
  return {
    sizeAfterUsd: u(a.core.sizeUsd), collateralAfterUsd: u(a.core.collateralUsd),
    closeFeeUsd: u(a.closeFee), impactFeeUsd: u(a.impactFee), borrowFeeUsd: u(a.borrowFee), feeUsd: u(a.fee),
    pnlUsd: u(a.pnl), receiveUsd: u(a.receive),
    liqBefore: lb, liqAfter: la, distBefore: distanceToLiq(s.core.side, mark, lb), distAfter: distanceToLiq(s.core.side, mark, la),
    leverageBefore: u(s.core.sizeUsd) / u(s.core.collateralUsd), leverageAfter: u(a.core.sizeUsd) / u(a.core.collateralUsd),
  };
}

/** Smallest share (0..max, step 1 %) whose preview reaches `targetDist`; null when even `max` does not. */
export function fractionForDistance(
  s: { core: PositionCore; custody: PriceCustody; collateralCustody: ReduceRateCustody }, targetDist: number, mark: number, nowSec: number, max = 0.9,
): number | null {
  for (let pct = 1; pct <= Math.round(max * 100); pct++) {
    const delta = (s.core.sizeUsd * BigInt(pct)) / 100n;
    if (delta <= 0n) continue;
    try {
      if (previewReduce(s, delta, mark, nowSec).distAfter >= targetDist) return pct / 100;
    } catch {
      return null;
    }
  }
  return null;
}

// ---- Close the whole position (entirePosition) and the USDC payout of a long ---------------------------------------
// Whole position: the same fee rule on the full size; payout = collateral + PnL - fees (nothing when that is below 0,
// i.e. the position is at or past its liquidation price). Checked against DecreasePositionEvents of mainnet full closes
// and in simulation (the same script, --entire).
export interface ClosePreview {
  closeFeeUsd: number;
  impactFeeUsd: number;
  borrowFeeUsd: number;
  feeUsd: number;
  pnlUsd: number;
  /** USD paid out before any swap: max(0, collateral + PnL - fees). */
  receiveUsd: number;
}

export function closeAllAfter(p: PositionCore, custody: PriceCustody, collateralCustody: ReduceRateCustody, markX6: bigint, nowSec: bigint) {
  if (p.sizeUsd === 0n) throw new Error("closed position");
  const close = closeFeeUsd(p, custody);
  const s = custody.pricing.tradeImpactFeeScalar;
  const impactBps = s > 0n ? divCeil(p.sizeUsd * BPS_POWER, s) : 0n;
  const impact = (p.sizeUsd * impactBps) / BPS_POWER;
  const borrow = borrowFeeUsd(p, collateralCustody, nowSec);
  const fee = close + borrow;
  const pnl = pnlBeforeFeesUsd(p, markX6);
  const net = p.collateralUsd + pnl - fee;
  return { closeFee: close, impactFee: impact, borrowFee: borrow, fee, pnl, receive: net > 0n ? net : 0n };
}

export function previewCloseAll(s: { core: PositionCore; custody: PriceCustody; collateralCustody: ReduceRateCustody }, mark: number, nowSec: number): ClosePreview {
  const a = closeAllAfter(s.core, s.custody, s.collateralCustody, BigInt(Math.round(mark * 1e6)), BigInt(nowSec));
  const u = (x: bigint) => Number(x) / 1e6;
  return { closeFeeUsd: u(a.closeFee), impactFeeUsd: u(a.impactFee), borrowFeeUsd: u(a.borrowFee), feeUsd: u(a.fee), pnlUsd: u(a.pnl), receiveUsd: u(a.receive) };
}

/**
 * USDC paid out of the pool's internal swap for a long (decreasePositionWithInternalSwap): the USD amount, less the
 * pool's swap fee, floored per Jupiter's PoolSwapEvent (amountOutAfterFees = out - floor(out x feeBps / 1e4); 2 of 2
 * mainnet executions matched). feeBps is dynamic (8 and 12 bps observed); the app shows it as an estimate.
 */
export function usdcAfterSwap(usdX6: bigint, feeBps: bigint): bigint {
  return usdX6 - (usdX6 * feeBps) / BPS_POWER;
}
/** Swap fee used for the preview of a USDC payout (observed 8-12 bps on mainnet, 2026-12-10). */
export const SWAP_FEE_BPS_ESTIMATE = 12n;

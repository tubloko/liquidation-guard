// GMTrade position math. Pure, no I/O. Every rule and its public source (GMX v2 docs, GMTrade docs, on-chain
// observation) is logged in docs/gmtrade.md; the short form:
//
//   PnL (index price)      long: sizeInTokens x index.min - sizeInUsd     short: sizeInUsd - sizeInTokens x index.max
//   collateral value       collateralAmount x collateral.min
//   borrow fee (USD)       sizeInUsd x (cumulative borrowing factor of the side - position's factor), the cumulative
//                          projected from the market's borrowing clock to now at the current rate
//   funding fee (tokens)   sizeInUsd x (funding amount per size of side+collateral - position's) / 1e30 (rounded up),
//                          projected from the funding clock to now when the side pays; "pure" pools hold both halves
//                          in one entry, so the per-collateral value is entry / 2
//   close fee (USD)        sizeInUsd x order fee factor (positive-impact factor when closing reduces the long/short
//                          open-interest imbalance, else negative-impact factor; user fee discounts not applied)
//   liquidatable when      collateral value + PnL - borrow - funding - close fee < max(min collateral value,
//                          sizeInUsd x min collateral factor for liquidation)   (market-closed factor when closed)
//   Capped negative price impact is part of the check (GMX docs) but its cap factor is 0 in every GMTrade market
//   (2026-12-08); a market with a non-zero cap gets a note and the row stays unverified.
// USD values and prices are x 1e20 (prices per raw token unit), as on chain and in the keeper API.
import { USD_UNIT, FUNDING_ADJ } from "./constants.ts";
import type { GmMarket, GmPosition, Pool, Side } from "./layout.ts";

export interface TokenPrice {
  /** USD x 1e20 per raw token unit. */
  min: bigint;
  max: bigint;
  /** Unix seconds of the price. */
  ts: number;
  /** The market of this token is open (RWA markets close off-hours). */
  open: boolean;
  decimals: number;
  name: string;
}
export type Prices = Record<string, TokenPrice>;

const ceilDiv = (a: bigint, b: bigint) => (a <= 0n ? a / b : (a + b - 1n) / b);
const abs = (x: bigint) => (x < 0n ? -x : x);
const u = (x: bigint) => Number(x) / 1e20;

/** Per-collateral value of a pool entry (pure pools keep both halves in `long`). */
export function poolValue(p: Pool, longToken: boolean): bigint {
  if (p.pure) return p.long / 2n;
  return longToken ? p.long : p.short;
}
/** Total of a pool (both collateral halves). */
export const poolTotal = (p: Pool): bigint => (p.pure ? p.long : p.long + p.short);

export const isLongCollateral = (pos: Pick<GmPosition, "collateralToken">, m: Pick<GmMarket, "longToken">) => pos.collateralToken === m.longToken;

/** Price PnL (USD x 1e20) at the given index prices (long at min, short at max). */
export function pricePnl(pos: GmPosition, index: Pick<TokenPrice, "min" | "max">): bigint {
  return pos.side === "long" ? pos.sizeInTokens * index.min - pos.sizeInUsd : pos.sizeInUsd - pos.sizeInTokens * index.max;
}

/** Does this side pay funding at the current factor? */
export const paysFunding = (side: Side, f: bigint) => (side === "long" ? f > 0n : f < 0n);

/**
 * Borrowing factor per second (x 1e20) for one side: the market's kink (or power) model at its current usage.
 * The usage definition was fitted on chain (docs/gmtrade.md): usage = max(reserved / (pool x reserve factor),
 * reserved / (pool x open-interest reserve factor)), not capped at 1; reserved = open interest in tokens x index max
 * (longs) or open interest in USD (shorts); pool = the side's token amount x its min price (pure pools: half).
 * Only the side with the larger open interest pays (GMX docs). null when a price is missing.
 */
export function borrowRatePerSecond(m: GmMarket, side: Side, px: Prices): number | null {
  const idx = px[m.indexToken], tok = px[side === "long" ? m.longToken : m.shortToken];
  if (!idx || !tok) return null;
  const oi = poolTotal(m.pools.openInterest[side]), other = poolTotal(m.pools.openInterest[side === "long" ? "short" : "long"]);
  if (oi <= other) return 0;
  const poolTokens = m.pools.primary.pure ? m.pools.primary.long / 2n : side === "long" ? m.pools.primary.long : m.pools.primary.short;
  const poolUsd = u(poolTokens * tok.min);
  if (!(poolUsd > 0)) return null;
  const reserved = side === "long" ? u(poolTotal(m.pools.openInterestInTokens.long) * idx.max) : u(oi);
  const c = m.cfg;
  const rf = u(c.reserveFactor), orf = u(c.openInterestReserveFactor);
  const usage = Math.max(rf > 0 ? reserved / (poolUsd * rf) : 0, orf > 0 ? reserved / (poolUsd * orf) : 0);
  const opt = u(c.borrowingFeeOptimalUsage[side]);
  if (opt > 0) {
    const base = u(c.borrowingFeeBase[side]), above = u(c.borrowingFeeAboveOptimal[side]);
    let r = base * usage;
    if (usage > opt && opt < 1) r += ((above - base) * (usage - opt)) / (1 - opt);
    return r;
  }
  return (u(c.borrowingFeeFactor[side]) * reserved ** u(c.borrowingFeeExponent[side])) / poolUsd;
}

/**
 * Funding factor per second (signed, fraction: > 0 longs pay) at the market's funding clock (`start`), evolved to
 * `now` by the adaptive-funding rule of the GMX docs (https://docs.gmx.io/docs/trading/fees/ "Adaptive funding"),
 * and `avg` = the factor charged per second over [clock, now]. The docs ("Accrual and settlement") give two versions:
 * the average of the start and end rates since v2.2.1, the end rate before. GMTrade charges the END rate: it matched
 * the on-chain accrual in 72 / 72 market updates, the average in 64 / 72 (docs/gmtrade.md).
 *   imbalance = (|OI long - OI short| / (OI long + OI short)) ^ funding_fee_exponent      (USD open interest)
 *   imbalance > threshold for stable funding, or the larger side flipped: the rate moves toward the larger side
 *     paying by imbalance x increase factor per second; below the decrease threshold it decays toward zero by the
 *     decrease factor per second; otherwise it stays; |rate| <= max factor per second.
 *   either side with no open interest: nothing accrues and the rate is kept.
 */
export interface FundingRate { start: number; now: number; avg: number }

export function fundingRate(m: GmMarket, nowSec: number): FundingRate {
  const f0 = u(m.fundingFactorPerSecond);
  const dt = Math.max(0, nowSec - m.clocks.funding);
  const L = u(poolTotal(m.pools.openInterest.long)), S = u(poolTotal(m.pools.openInterest.short));
  if (!(L > 0) || !(S > 0)) return { start: f0, now: f0, avg: 0 };
  const c = m.cfg;
  const imb = (Math.abs(L - S) / (L + S)) ** u(c.fundingFeeExponent);
  const dir = L > S ? 1 : L < S ? -1 : 0;
  const max = u(c.fundingFeeMaxFactorPerSecond);
  let f1 = f0;
  const flipped = dir !== 0 && f0 !== 0 && Math.sign(f0) !== dir;
  if (dir !== 0 && (flipped || imb > u(c.fundingFeeThresholdForStableFunding))) f1 = f0 + dir * imb * u(c.fundingFeeIncreaseFactorPerSecond) * dt;
  else if (imb < u(c.fundingFeeThresholdForDecreaseFunding)) {
    const d = u(c.fundingFeeDecreaseFactorPerSecond) * dt;
    f1 = Math.abs(f0) <= d ? 0 : f0 - Math.sign(f0) * d;
  }
  if (max > 0) f1 = Math.max(-max, Math.min(max, f1));
  return { start: f0, now: f1, avg: f1 };
}

/** Funding (USD x 1e20) this position accrues from the market's funding clock to now, when its side pays. */
export function projectedFundingUsd(pos: Pick<GmPosition, "side" | "sizeInUsd">, m: GmMarket, nowSec: number, fr: FundingRate | null): bigint {
  const rate = fr ? fr.avg : u(m.fundingFactorPerSecond);
  if (!(pos.side === "long" ? rate > 0 : rate < 0)) return 0n;
  const dt = Math.max(0, nowSec - m.clocks.funding);
  return (pos.sizeInUsd * BigInt(Math.round(Math.abs(rate) * dt * 1e20))) / USD_UNIT;
}

export interface Fees {
  /** USD x 1e20 each. */
  borrow: bigint;
  funding: bigint;
  close: bigint;
  total: bigint;
  /** Close fee factor used (x 1e20). */
  closeFactor: bigint;
  /** The funding fee as it is owed: raw collateral-token units (settled per size + projected), valued in `funding`
   *  at collateral.min. When the collateral is the index token its USD value moves with the price. */
  fundingTokens: bigint;
}

/**
 * Pending fees of the position at `nowSec`. `borrowRate` (x 1e20 per second, as a number) projects the cumulative
 * borrowing factor from the market's borrowing clock to now; without it nothing is projected (the market's last
 * update is usually seconds to minutes old; the error is size x rate x age).
 */
export function pendingFees(pos: GmPosition, m: GmMarket, collateral: TokenPrice, nowSec: number, borrowRate: number | null, fundingRate: FundingRate | null = null): Fees {
  const side = pos.side;
  // Borrow: the side's cumulative factor (long_token_amount = longs, short_token_amount = shorts; checked on 1,000
  // trade events), projected to now.
  const cum = side === "long" ? m.pools.borrowingFactor.long : m.pools.borrowingFactor.short;
  const dtB = Math.max(0, nowSec - m.clocks.borrowing);
  const proj = borrowRate && borrowRate > 0 ? BigInt(Math.floor(borrowRate * dtB * 1e20)) : 0n;
  const dBf = cum + proj - pos.borrowingFactor;
  const borrow = dBf > 0n ? (pos.sizeInUsd * dBf) / USD_UNIT : 0n;
  // Funding: amount per size of this side and collateral; projection while this side pays (docs: size x dt x factor).
  const per = poolValue(m.pools.fundingAmountPerSize[side], isLongCollateral(pos, m));
  const dF = per - pos.fundingFeeAmountPerSize;
  let amount = dF > 0n ? ceilDiv(pos.sizeInUsd * dF, USD_UNIT * FUNDING_ADJ) : 0n;
  // Projection since the market's funding clock: size x seconds x rate (USD), converted to collateral tokens at the
  // current collateral price (funding is charged in collateral tokens).
  const fproj = projectedFundingUsd(pos, m, nowSec, fundingRate);
  if (fproj > 0n && collateral.min > 0n) amount += ceilDiv(fproj, collateral.min);
  const funding = amount * collateral.min;
  // Close fee: lower factor when closing this position reduces the long/short open-interest imbalance (GMX docs).
  const oiL = poolTotal(m.pools.openInterest.long), oiS = poolTotal(m.pools.openInterest.short);
  const before = abs(oiL - oiS);
  const after = side === "long" ? abs(oiL - pos.sizeInUsd - oiS) : abs(oiL - (oiS - pos.sizeInUsd));
  const closeFactor = after < before ? m.cfg.orderFeeFactorForPositiveImpact : m.cfg.orderFeeFactorForNegativeImpact;
  const close = (pos.sizeInUsd * closeFactor) / USD_UNIT;
  return { borrow, funding, close, total: borrow + funding + close, closeFactor, fundingTokens: amount };
}

/** Collateral the position must keep (USD x 1e20): max(min collateral value, size x min collateral factor for
 *  liquidation); the market-closed factor applies while the index market is closed (RWA off-hours). */
export function minCollateralUsd(pos: Pick<GmPosition, "sizeInUsd">, m: GmMarket, marketOpen: boolean): bigint {
  const closedF = m.cfg.marketClosedMinCollateralFactorForLiquidation;
  const factor = !marketOpen && closedF > 0n ? closedF : m.cfg.minCollateralFactorForLiquidation;
  const byFactor = (pos.sizeInUsd * factor) / USD_UNIT;
  return byFactor > m.cfg.minCollateralValue ? byFactor : m.cfg.minCollateralValue;
}

/** Remaining collateral (USD x 1e20) at the given prices: collateral value + price PnL - fees. */
export function remainingCollateral(pos: GmPosition, index: Pick<TokenPrice, "min" | "max">, collateral: Pick<TokenPrice, "min">, fees: Fees): bigint {
  return pos.collateralAmount * collateral.min + pricePnl(pos, index) - fees.total;
}

export const isLiquidatable = (pos: GmPosition, m: GmMarket, index: TokenPrice, collateral: TokenPrice, fees: Fees): boolean =>
  remainingCollateral(pos, index, collateral, fees) < minCollateralUsd(pos, m, index.open);

/** "WSOL" moves with "SOL", "WBTC" with "BTC": the collateral's price is linked to the index price. */
export const linkedCollateral = (index: Pick<TokenPrice, "name">, collateral: Pick<TokenPrice, "name">) =>
  !!index.name && (collateral.name === index.name || collateral.name === `W${index.name}`);

export interface Valuation {
  side: Side;
  sizeUsd: number;
  /** Whole index tokens. */
  tokens: number;
  collateralUsd: number;
  /** Mark (mid of the keeper price) per whole index token. */
  mark: number;
  /** The liquidation-side index price per whole token (long: min, short: max): the price the rule is checked at. */
  ref: number;
  entry: number;
  /** Price PnL at the liquidation-side price (long: min, short: max). */
  pnlUsd: number;
  fees: { borrow: number; funding: number; close: number; total: number };
  thresholdUsd: number;
  /** Remaining collateral - threshold, USD (< 0 = liquidatable now). */
  bufferUsd: number;
  /** Liquidation-side index price per whole token at which the position becomes liquidatable, or null when no
   *  positive price liquidates it. */
  liqPrice: number | null;
  /** The collateral token moves with the index (e.g. WSOL on a SOL market): its value is scaled with the price. */
  linked: boolean;
  /** Linear model of the rule at index price P (per whole token, liquidation side), used by the liquidation price and
   *  the what-if: remaining(P) - threshold = scaledUsd x P / ref + fixedUsd + side x (tokens x P - size), where
   *  scaledUsd is the part that moves with the price (linked collateral net of the funding owed in it). */
  model: { scaledUsd: number; fixedUsd: number };
}

/** Everything the row needs, in USD floats (display), from exact inputs. */
export function valuate(pos: GmPosition, m: GmMarket, index: TokenPrice, collateral: TokenPrice, nowSec: number, borrowRate: number | null, fundingRate: FundingRate | null = null): Valuation {
  const fees = pendingFees(pos, m, collateral, nowSec, borrowRate, fundingRate);
  const thr = minCollateralUsd(pos, m, index.open);
  const scale = 10 ** index.decimals;
  const tokens = Number(pos.sizeInTokens) / scale;
  const sizeUsd = u(pos.sizeInUsd);
  const collateralUsd = u(pos.collateralAmount * collateral.min);
  const pnl = pricePnl(pos, index);
  const ref = ((pos.side === "long" ? Number(index.min) : Number(index.max)) * scale) / 1e20;
  const linked = linkedCollateral(index, collateral) && ref > 0;
  // Collateral and the funding fee are both collateral tokens: when they move with the index, so does their net value.
  // Borrow and close fees are USD amounts.
  const netColl = u((pos.collateralAmount - fees.fundingTokens) * collateral.min);
  const scaledUsd = linked ? netColl : 0;
  const fixedUsd = (linked ? 0 : netColl) - u(fees.borrow) - u(fees.close) - u(thr);
  // Solve scaledUsd x P / ref + fixedUsd + s x (tokens x P - size) = 0, s = +1 long, -1 short.
  const sgn = pos.side === "long" ? 1 : -1;
  const slope = scaledUsd / (ref || 1) + sgn * tokens;
  const icpt = fixedUsd - sgn * sizeUsd;
  let liq: number | null = null;
  if (tokens > 0 && slope !== 0) {
    const p = -icpt / slope;
    // Liquidated below p for a long (slope > 0), above p for a short (slope < 0); otherwise no price liquidates it.
    liq = p > 0 && (pos.side === "long" ? slope > 0 : slope < 0) ? p : null;
  }
  return {
    side: pos.side,
    sizeUsd,
    tokens,
    collateralUsd,
    mark: (((Number(index.min) + Number(index.max)) / 2) * scale) / 1e20,
    ref,
    entry: tokens > 0 ? sizeUsd / tokens : 0,
    pnlUsd: u(pnl),
    fees: { borrow: u(fees.borrow), funding: u(fees.funding), close: u(fees.close), total: u(fees.total) },
    thresholdUsd: u(thr),
    bufferUsd: u(pos.collateralAmount * collateral.min + pnl - fees.total - thr),
    liqPrice: liq,
    linked,
    model: { scaledUsd, fixedUsd },
  };
}

/**
 * Holding cost per hour (USD; > 0 = cost, < 0 = income): borrow (when this side pays) + funding (paid, or received
 * scaled by paying OI / receiving OI, GMX docs "Funding fees").
 */
export function holdingPerHour(pos: GmPosition, m: GmMarket, borrowRate: number | null, fundingRate: FundingRate | null = null): { borrow: number | null; funding: number; total: number | null } {
  const size = u(pos.sizeInUsd);
  const fs = fundingRate ? fundingRate.now : u(m.fundingFactorPerSecond);
  const f = Math.abs(fs);
  const oiL = u(poolTotal(m.pools.openInterest.long)), oiS = u(poolTotal(m.pools.openInterest.short));
  let funding = 0;
  if (f > 0) {
    if (pos.side === "long" ? fs > 0 : fs < 0) funding = size * f * 3600;
    else {
      const paying = pos.side === "long" ? oiS : oiL, receiving = pos.side === "long" ? oiL : oiS;
      funding = receiving > 0 ? -size * f * 3600 * (paying / receiving) : 0;
    }
  }
  const borrow = borrowRate === null ? null : size * borrowRate * 3600;
  return { borrow, funding, total: borrow === null ? null : borrow + funding };
}

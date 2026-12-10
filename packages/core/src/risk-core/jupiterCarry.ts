// Borrow ("carry") math for Jupiter Perps. Pure, bigint. Checked live in spike SP4 (2026-12-01):
//   cumulativeInterestRate (custody, u128) = cumulative borrow cost as a fraction of size x1e9.
//   hourlyFundingDbps is only used by the legacy linear mode; it is 0 on all custodies (jump-rate curve).
//   The borrow rate of a position comes from its COLLATERAL custody (short: the stable it borrowed).
import type { Custody, Position } from "../jupiter/layout.ts";
import { BPS_POWER, DBPS_POWER, HOURS_PER_YEAR, RATE_POWER } from "../jupiter/constants.ts";

const divCeil = (a: bigint, b: bigint) => (a % b === 0n ? a / b : a / b + 1n);
const max0 = (a: bigint) => (a > 0n ? a : 0n);

type RateCustody = Pick<Custody, "assets" | "fundingRateState" | "jumpRateState" | "debt" | "borrowLendInterestsAccured">;

export const debtTokens = (c: RateCustody) => divCeil(max0(c.debt - c.borrowLendInterestsAccured), RATE_POWER);

/** Utilisation x1e9 (borrow-lend debt counts as both owned and locked). */
export function utilization(c: RateCustody): bigint {
  const owned = c.assets.owned + debtTokens(c), locked = c.assets.locked + debtTokens(c);
  return owned > 0n && locked > 0n ? (locked * RATE_POWER) / owned : 0n;
}

/** Current hourly borrow rate, fraction of size x1e9 per hour. */
export function hourlyBorrowRate(c: RateCustody): bigint {
  const owned = c.assets.owned + debtTokens(c), locked = c.assets.locked + debtTokens(c);
  if (c.fundingRateState.hourlyFundingDbps !== 0n) {
    const hourly = (c.fundingRateState.hourlyFundingDbps * RATE_POWER) / DBPS_POWER;
    return owned > 0n && locked > 0n ? divCeil(locked * hourly, owned) : 0n;
  }
  const { minRateBps, maxRateBps, targetRateBps, targetUtilizationRate } = c.jumpRateState;
  const u = utilization(c);
  let yearly: bigint;
  if (u <= targetUtilizationRate) {
    if (targetUtilizationRate === 0n) return 0n;
    yearly = ((divCeil((targetRateBps - minRateBps) * u, targetUtilizationRate) + minRateBps) * RATE_POWER) / BPS_POWER;
  } else {
    const denom = max0(RATE_POWER - targetUtilizationRate);
    if (denom === 0n) return 0n;
    yearly = ((divCeil(max0(maxRateBps - targetRateBps) * max0(u - targetUtilizationRate), denom) + targetRateBps) * RATE_POWER) / BPS_POWER;
  }
  return yearly / HOURS_PER_YEAR;
}

/** On-chain cumulative rate only moves when the custody is touched: project it to `nowSec`. */
export function projectedCumulativeInterest(c: RateCustody, nowSec: bigint): bigint {
  const f = c.fundingRateState;
  if (nowSec <= f.lastUpdate || c.assets.owned === 0n) return f.cumulativeInterestRate;
  return f.cumulativeInterestRate + divCeil(hourlyBorrowRate(c) * (nowSec - f.lastUpdate), 3600n);
}

type FeePosition = Pick<Position, "sizeUsd" | "cumulativeInterestSnapshot">;

/** Outstanding borrow fee, USD x1e6. Without `nowSec` the stored (stale) cumulative rate is used. */
export function borrowFeeUsd(p: FeePosition, collateralCustody: RateCustody, nowSec?: bigint): bigint {
  if (p.sizeUsd === 0n) return 0n;
  const cum = nowSec === undefined ? collateralCustody.fundingRateState.cumulativeInterestRate : projectedCumulativeInterest(collateralCustody, nowSec);
  return divCeil(max0(cum - p.cumulativeInterestSnapshot) * p.sizeUsd, RATE_POWER);
}

/** Instant hourly carry at current utilisation, USD x1e6 per hour ("≈"). */
export const instantHourlyCarryUsd = (p: FeePosition, collateralCustody: RateCustody) =>
  (p.sizeUsd * hourlyBorrowRate(collateralCustody)) / RATE_POWER;

/** Borrow APR in percent, for display. */
export const borrowAprPct = (c: RateCustody) => (Number(hourlyBorrowRate(c)) / 1e9) * 8760 * 100;

export interface CumSample { cum: bigint; t: bigint }

/**
 * Assumption-free measured rate between two custody samples (fraction x1e9 per hour), or null if the
 * window is shorter than `minWindowSec` (short windows are dominated by per-touch rounding, see SP4).
 */
export function measuredHourlyRate(a: CumSample, b: CumSample, minWindowSec = 300n): number | null {
  const dt = b.t - a.t;
  if (dt < minWindowSec || b.cum < a.cum) return null;
  return (Number(b.cum - a.cum) / Number(dt)) * 3600;
}

/** Measured hourly carry in USD (float) for a position from a measured rate. */
export const measuredHourlyCarryUsd = (sizeUsd: bigint, rateX1e9PerHour: number) => (Number(sizeUsd) / 1e6) * (rateX1e9PerHour / 1e9);

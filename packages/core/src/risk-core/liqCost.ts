// What a liquidation would cost a position at its liquidation price, per venue. Pure, no I/O; every number is an
// estimate. The rules per venue, and the checks against recorded liquidations in test/liqCost.test.ts:
//
//   Kamino        partial: one liquidation repays up to close factor x total debt (10% in every market read), capped by
//                 the largest borrow, the market's max-at-once value and the largest collateral; all of it when LTV at
//                 the threshold is above the market's insolvency LTV (95%) or a borrow is below the full-liquidation
//                 value ($2). Penalty = repaid x bonus; at the threshold the bonus is the larger minimum bonus of the
//                 collateral / debt reserve pair (elevation group: capped by the group's max bonus). Worst pair shown.
//   marginfi      partial: liquidators may only bring the account back to the threshold, so the amount grows with how far
//                 the price is past the liquidation price: per 1% past, repaid = 1% of weighted debt / (wL - (1+p) wA).
//                 Premium p = max(receivership cap = max(FeeState liquidation max fee, 5%), classic liquidator +
//                 insurance fee of the debt bank). No cap reached -> all of it.
//   Jupiter Lend  partial, the same restore-to-threshold rule with wA = the vault's liquidation threshold, wL = 1 and
//                 p = the vault's liquidation penalty.
//   Jupiter Perps full close; nothing is returned: the margin left at the liquidation price (size / max leverage) is the
//                 penalty on top of the close and borrow fees a close would pay anyway.
//   GMTrade       full close; liquidation fee = size x the market's liquidation fee factor; the remaining collateral is
//                 returned.
//   Phoenix       not available: Phoenix's docs give no liquidation fee or size rule.
//   Hyperliquid   market orders on the book first, no liquidation fee, the margin left stays with the trader; positions
//                 over $100k go 20% at a time. Only a backstop liquidation (equity below 2/3 of maintenance margin before
//                 the book closes it) keeps the maintenance margin: that is the "up to" penalty.

export type LiqCostVenue = "kamino" | "marginfi" | "jlend" | "jupiter" | "gmtrade" | "phoenix" | "hyperliquid";

export interface LiqCost {
  venue: LiqCostVenue;
  /** Borrow: debt liquidators repay (per 1% past the liquidation price when `perPct`). Perps: the size closed. USD. */
  liquidatedValueUsd: number | null;
  /** What the position loses beyond the repaid debt / the fees a normal close pays: bonus, premium, penalty, fee. */
  penaltyUsd: number | null;
  /** penaltyUsd / liquidatedValueUsd. */
  penaltyRate: number | null;
  partial: boolean;
  /** The repaid amount grows with how far the price goes past the liquidation price; numbers are per 1% past. */
  perPct?: boolean;
  /** The rate is the highest the liquidator may pick (several pairs or paths). */
  upTo?: boolean;
  /** Total debt (borrow) or size (perps) at the liquidation price, USD. */
  totalUsd: number | null;
  /** One line: the rule behind the numbers. */
  note: string;
}

export const NOT_AVAILABLE = (venue: LiqCostVenue, note: string): LiqCost => ({
  venue, liquidatedValueUsd: null, penaltyUsd: null, penaltyRate: null, partial: false, totalUsd: null, note,
});

const fin = (x: number) => Number.isFinite(x);

// ---- perps ----------------------------------------------------------------------------------------------------------

/**
 * Jupiter Perps: the whole position is closed. At the liquidation price the equity left equals max loss = size / max
 * leverage + close fee + borrow fee; the program keeps all of it (transferAmountUsd = 0 in every liquidation event
 * read), so the extra loss compared with closing at that price is max loss - close fee - borrow fee.
 */
export function jupiterLiqCost(p: { sizeUsd: number; maxLossUsd: number; closeFeeUsd: number; borrowFeeUsd: number }): LiqCost {
  const pen = Math.max(0, p.maxLossUsd - p.closeFeeUsd - p.borrowFeeUsd);
  if (!(p.sizeUsd > 0) || !fin(pen)) return NOT_AVAILABLE("jupiter", "Position size or fees could not be read.");
  return {
    venue: "jupiter", liquidatedValueUsd: p.sizeUsd, penaltyUsd: pen, penaltyRate: pen / p.sizeUsd, partial: false, totalUsd: p.sizeUsd,
    note: "Jupiter closes the whole position and keeps the margin left (size / max leverage); nothing is returned.",
  };
}

/** GMTrade (GMX v2 rules): the whole position is closed; liquidation fee = size x the market's liquidation fee factor. */
export function gmtradeLiqCost(p: { sizeUsd: number; liquidationFeeFactor: number | null }): LiqCost {
  if (!(p.sizeUsd > 0) || p.liquidationFeeFactor === null || !fin(p.liquidationFeeFactor)) return NOT_AVAILABLE("gmtrade", "The market's liquidation fee could not be read.");
  const pen = p.sizeUsd * p.liquidationFeeFactor;
  return {
    venue: "gmtrade", liquidatedValueUsd: p.sizeUsd, penaltyUsd: pen, penaltyRate: p.liquidationFeeFactor, partial: false, totalUsd: p.sizeUsd,
    note: "GMTrade closes the whole position, charges the market's liquidation fee and returns the collateral left.",
  };
}

export const phoenixLiqCost = (): LiqCost => NOT_AVAILABLE("phoenix", "Phoenix publishes no liquidation fee or size rule.");

/** Hyperliquid: positions above this value go to the book 20% at a time (docs: trading/liquidations). */
export const HL_PARTIAL_ABOVE_USD = 100_000;
export const HL_PARTIAL_SHARE = 0.2;

/**
 * Hyperliquid (https://hyperliquid.gitbook.io/hyperliquid-docs/trading/liquidations): the position is first closed with
 * market orders on the book; there is no clearance fee and the margin left stays with the trader. Only when equity falls
 * below 2/3 of the maintenance margin before the book closes it does the liquidator vault take it over, and then the
 * maintenance margin is not returned. So the penalty is 0 through the book and up to the maintenance margin at the
 * liquidation price (`maintenanceUsd`). Above $100k of position value, 20% goes to the book at a time.
 */
export function hyperliquidLiqCost(p: { sizeUsd: number; maintenanceUsd: number | null; cross: boolean }): LiqCost {
  if (!(p.sizeUsd > 0) || p.maintenanceUsd === null || !fin(p.maintenanceUsd)) return NOT_AVAILABLE("hyperliquid", "The market's margin tiers could not be read.");
  const partial = p.sizeUsd > HL_PARTIAL_ABOVE_USD;
  const pen = Math.max(0, p.maintenanceUsd);
  return {
    venue: "hyperliquid", liquidatedValueUsd: partial ? p.sizeUsd * HL_PARTIAL_SHARE : p.sizeUsd, penaltyUsd: pen, penaltyRate: pen / p.sizeUsd, partial, upTo: true, totalUsd: p.sizeUsd,
    note:
      "Hyperliquid first closes it with market orders: no liquidation fee, the margin left stays yours. " +
      (partial ? "Over $100k, 20% goes to the book at a time. " : "") +
      `Only if the book cannot close it in time does the backstop vault take ${p.cross ? "every cross position" : "it"} and keep the maintenance margin.`,
  };
}

// ---- borrow ---------------------------------------------------------------------------------------------------------

/** A leg of a borrow position as the rules need it: USD now and whether it moves with SOL. */
export interface CostLeg { usd: number; sol: boolean }

/** How the position's legs are valued at the liquidation price: SOL legs scaled by liqPrice / solPrice (SOL trigger). */
export function scaleAtLiq(legs: CostLeg[], k: number): number[] {
  return legs.map((l) => l.usd * (l.sol ? k : 1));
}

export interface KaminoLiqParams {
  /** LendingMarket.liquidation_max_debt_close_factor_pct / 100. */
  closeFactor: number;
  /** LendingMarket.insolvency_risk_unhealthy_ltv_pct / 100: above it one liquidation may repay everything. */
  insolvencyLtv: number;
  /** LendingMarket.min_full_liquidation_value_threshold (USD): a smaller borrow is liquidated in full. */
  minFullUsd: number;
  /** LendingMarket.max_liquidatable_debt_market_value_at_once (USD). */
  maxAtOnceUsd: number;
  /** ReserveConfig.min_liquidation_bonus_bps of each collateral / debt leg (same order as the legs). */
  collBonusBps: number[];
  debtBonusBps: number[];
  /** The elevation group's max_liquidation_bonus_bps when the obligation is in one, else null. */
  emodeMaxBonusBps: number | null;
}

/**
 * Kamino at the liquidation threshold. `k` = liqPrice / solPrice for a SOL trigger (1 otherwise); `liqLtv` = the
 * obligation's liquidation LTV (unhealthy borrow value / deposits), which is its LTV at the threshold; `bfDebtUsd` =
 * borrow-factor-adjusted debt now (for the no-borrow-factor LTV the bonus is capped by).
 */
export function kaminoLiqCost(
  p: { collateral: CostLeg[]; debt: CostLeg[]; liqLtv: number | null; debtUsd: number; bfDebtUsd: number; k: number },
  m: KaminoLiqParams,
): LiqCost {
  const coll = scaleAtLiq(p.collateral, p.k), debt = scaleAtLiq(p.debt, p.k);
  const collUsd = coll.reduce((s, x) => s + x, 0), debtUsd = debt.reduce((s, x) => s + x, 0);
  if (!(debtUsd > 0) || !(collUsd > 0) || !m.collBonusBps.length || !m.debtBonusBps.length) return NOT_AVAILABLE("kamino", "Reserve prices or liquidation settings could not be read.");
  // Bonus at the threshold (user LTV - unhealthy LTV = 0): max(min bonus of the pair), e-mode cap, never past 1 - no-bf LTV.
  const noBfLtv = p.liqLtv !== null && p.bfDebtUsd > 0 ? p.liqLtv * (p.debtUsd / p.bfDebtUsd) : 0;
  const pairBonus = (c: number, d: number) => {
    let b = Math.max(c, d) / 1e4;
    if (m.emodeMaxBonusBps !== null) b = Math.min(b, m.emodeMaxBonusBps / 1e4);
    return Math.max(0, Math.min(b, 1 - noBfLtv));
  };
  const bonuses = m.collBonusBps.flatMap((c) => m.debtBonusBps.map((d) => pairBonus(c, d)));
  const bonus = Math.max(...bonuses);
  const upTo = Math.min(...bonuses) < bonus;
  const largestBorrow = Math.max(...debt), largestColl = Math.max(...coll);
  const insolvent = p.liqLtv !== null && p.liqLtv >= m.insolvencyLtv;
  let repaid: number;
  let partial = true;
  let note: string;
  if (largestBorrow < m.minFullUsd) {
    repaid = debtUsd;
    partial = false;
    note = "Borrows under Kamino's full-liquidation value are repaid in full.";
  } else {
    const cf = insolvent ? 1 : m.closeFactor;
    repaid = Math.min(debtUsd * cf, largestBorrow, m.maxAtOnceUsd, largestColl / (1 + bonus));
    partial = repaid < debtUsd * 0.999;
    note = insolvent
      ? `At this threshold the LTV reaches Kamino's insolvency level (${Math.round(m.insolvencyLtv * 100)}%), so one liquidation may repay all of it.`
      : `Each liquidation repays up to ${Math.round(m.closeFactor * 100)}% of the debt; it repeats while the position stays past the threshold.`;
  }
  return { venue: "kamino", liquidatedValueUsd: repaid, penaltyUsd: repaid * bonus, penaltyRate: bonus, partial, upTo, totalUsd: debtUsd, note };
}

/**
 * Restore-to-threshold rule (marginfi, Jupiter Lend): a liquidation may only bring the position back to its threshold.
 * Per 1% the weighted collateral falls past the threshold the shortfall is 1% of the weighted debt; each $1 repaid
 * lowers weighted debt by wL and weighted collateral by (1 + p) wA. When (1 + p) wA >= wL a liquidation cannot restore
 * the position: all of it can be liquidated.
 */
export function restoreLiqCost(
  venue: "marginfi" | "jlend",
  p: { debtUsd: number; wA: number; wL: number; rate: number; upTo?: boolean },
): LiqCost {
  if (!(p.debtUsd > 0) || !(p.wL > 0) || !(p.wA >= 0) || !(p.rate >= 0) || !fin(p.rate)) return NOT_AVAILABLE(venue, "Weights or the liquidation penalty could not be read.");
  const g = p.wL - (1 + p.rate) * p.wA;
  const per = g > 1e-6 ? (0.01 * p.wL * p.debtUsd) / g : Infinity;
  const full = per >= p.debtUsd;
  const repaid = full ? p.debtUsd : per;
  const who = venue === "marginfi" ? "marginfi" : "Jupiter Lend";
  return {
    venue, liquidatedValueUsd: repaid, penaltyUsd: repaid * p.rate, penaltyRate: p.rate, partial: !full, perPct: !full, upTo: p.upTo, totalUsd: p.debtUsd,
    note: full
      ? `With these weights a ${who} liquidation cannot bring the position back, so all of the debt can be repaid.`
      : `${who} liquidates only enough to bring the position back to its threshold; the amount grows with every 1% past the liquidation price.`,
  };
}

/** marginfi premium: max(receivership cap, classic fees as a share of the debt repaid). */
export function marginfiPremium(feeStateMaxFee: number | null, classicFees: number[]): { rate: number; upTo: boolean } {
  const rcv = Math.max(feeStateMaxFee ?? 0, MARGINFI_PREMIUM_MIN);
  // Classic: the liquidator pays (1 - f) of the seized asset's value: penalty / repaid = f / (1 - f).
  const classic = classicFees.length ? Math.max(...classicFees.map((f) => (f < 1 ? f / (1 - f) : 0))) : 0;
  return { rate: Math.max(rcv, classic), upTo: true };
}
/** marginfi LIQUIDATION_BONUS_FEE_MINIMUM (receivership premium floor of the cap). */
export const MARGINFI_PREMIUM_MIN = 0.05;
/** Bank liquidation fees, u32 fraction (u32::MAX = 100%); 0 means the default 2.5%. */
export const MARGINFI_DEFAULT_LIQ_FEE = 0.025;

// ---- display --------------------------------------------------------------------------------------------------------

const usd = (n: number) => {
  const a = Math.abs(n);
  if (a >= 1e6) return `$${(n / 1e6).toFixed(a >= 1e7 ? 0 : 1)}M`;
  if (a >= 1e4) return `$${Math.round(n / 1e3)}k`;
  if (a >= 1e3) return `$${(n / 1e3).toFixed(1)}k`;
  if (a >= 10) return `$${Math.round(n)}`;
  return `$${n.toFixed(2)}`;
};

/** The one line the sheets, the Closest card and the phone view show, e.g. "≈ $57 penalty · $5.7k of $57k debt repaid". */
export function liqCostText(c: LiqCost | null | undefined): string | null {
  if (!c) return null;
  if (c.penaltyUsd === null || c.liquidatedValueUsd === null) return "Not available";
  if (c.venue === "hyperliquid") return `up to ${usd(c.penaltyUsd)} penalty · ${c.partial ? `${usd(c.liquidatedValueUsd)} (20%) closed at a time` : `whole ${usd(c.liquidatedValueUsd)} position closed`}`;
  const pen = `≈ ${usd(c.penaltyUsd)} ${c.venue === "gmtrade" ? "fee" : "penalty"}`;
  if (c.venue === "jupiter" || c.venue === "gmtrade" || c.venue === "phoenix") return `${pen} · whole ${usd(c.liquidatedValueUsd)} position closed`;
  if (!c.partial) return `${pen} · all ${usd(c.liquidatedValueUsd)} of debt repaid`;
  if (c.perPct) return `${pen} · ${usd(c.liquidatedValueUsd)} repaid per 1% past`;
  return `${pen} · ${usd(c.liquidatedValueUsd)} of ${usd(c.totalUsd ?? c.liquidatedValueUsd)} debt repaid`;
}

/** The info-popover text: the rate and the rule. */
export function liqCostHow(c: LiqCost): string {
  const rate = c.penaltyRate !== null ? `${c.upTo ? "Up to " : ""}${(c.penaltyRate * 100).toFixed(c.penaltyRate < 0.01 ? 2 : 1)}% ${c.venue === "jupiter" || c.venue === "gmtrade" || c.venue === "hyperliquid" ? "of size" : "of what is repaid"}. ` : "";
  return `Estimate at the liquidation price. ${rate}${c.note}`;
}

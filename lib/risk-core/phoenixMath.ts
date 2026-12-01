// phoenixMath.ts — pure Phoenix perps liquidation math (no I/O, no SDK). Ported from spike SP3.
//
// Source of the formula: Rise SDK 0.10.0 `calculateLiquidationPriceUsd` / `solveLiquidationPriceUsd`
// (src/margin/liquidation.ts, MIT, Ellipsis Labs), which the SDK documents as the closed form of the
// Hawkeye-compatible static boundary: "at what mark of this market does the current subaccount become
// liquidatable if only that mark moves". We re-derive it here; no SDK code is copied.
//
//   Liquidatable  <=>  effectiveCollateral(P) < maintenanceMargin(P)
//   effectiveCollateral(P) = C_other + k * q * (P - E)        (k = uPnL risk factor if that uPnL > 0, else 1)
//   maintenanceMargin(P)   = MM_other + m * |q| * P           (m = maintenanceFactor / maxLeverage(tier))
//   => P* = (C_other - MM_other - k*q*E) / (m*|q| - k*q)
//
// q = signed base units (long > 0), E = entry price USD,
// C_other  = effective collateral without this market's uPnL (USDC + discounted spot + other markets' uPnL
//            + unsettled funding), MM_other = maintenance margin of the other markets in the same subaccount.
// Other markets are held at their current mark (the UI must say so). Resting limit orders are ignored
// (the SDK models them as an extra linear MM term; omitted here, see RESULT.md).

export const BPS = 10_000;

export interface PositionMarginInputs {
  /** signed base units, long > 0 */
  q: number;
  /** entry price, USD */
  entry: number;
  /** maintenance margin per $1 of notional for this position's size tier (e.g. 0.02 = 2%) */
  m: number;
  /** positive-uPnL discount (1 = counted fully). From market riskFactors.upnlBps / 1e4 */
  upnlFactor?: number;
  /** effective collateral of the subaccount excluding this market's uPnL, USD */
  collateralOther: number;
  /** maintenance margin of the subaccount's other markets, USD */
  maintenanceOther: number;
}

const solve = (i: PositionMarginInputs, k: number): number | null => {
  const num = i.collateralOther - i.maintenanceOther - k * i.q * i.entry;
  const den = i.m * Math.abs(i.q) - k * i.q;
  if (Math.abs(den) < 1e-15) return null;
  const p = num / den;
  return Number.isFinite(p) ? p : null;
};

/** Liquidation mark price in USD, or null when no positive price liquidates the subaccount. */
export function liquidationPrice(i: PositionMarginInputs): number | null {
  if (i.q === 0 || i.m <= 0) return null;
  const k = i.upnlFactor ?? 1;
  let p = solve(i, 1);
  if (p !== null && k < 1 && i.q * (p - i.entry) > 0) p = solve(i, k); // boundary in profit: discounted uPnL
  return p !== null && p > 0 ? p : null;
}

/** Equity minus maintenance at mark P (USD). < 0 means liquidatable. Used by the what-if slider. */
export function marginBuffer(i: PositionMarginInputs, P: number): number {
  const upnl = i.q * (P - i.entry);
  const k = upnl > 0 ? (i.upnlFactor ?? 1) : 1;
  return i.collateralOther + k * upnl - i.maintenanceOther - i.m * Math.abs(i.q) * P;
}

/** Signed distance from mark to liquidation, as a fraction of mark (long: negative = price must fall). */
export function distancePct(mark: number, liq: number | null): number | null {
  return liq === null || mark <= 0 ? null : (liq - mark) / mark;
}

/** Maintenance ratio for a size: maintenanceBps / 1e4 / maxLeverage of the tier containing |baseLots|. */
export function maintenanceRatio(
  baseLotsAbs: bigint,
  tiers: { maxSizeBaseLots: number | string; maxLeverage: number }[],
  maintenanceBps: number,
): number {
  const tier = tiers.find((t) => baseLotsAbs <= BigInt(t.maxSizeBaseLots)) ?? tiers[tiers.length - 1];
  return maintenanceBps / BPS / tier.maxLeverage;
}

/**
 * Builds the inputs for one position from the API's own per-subaccount margin block
 * (GET /v1/trader/state → snapshot.subaccounts[i].margin). This needs no market params:
 *   uPnL_target   = positionValue + virtualQuote            (both USD, signed)
 *   C_other       = effectiveCollateral - discounted uPnL_target
 *   MM_other      = maintenanceMargin - position.maintenanceMargin
 *   m             = position.maintenanceMargin / |positionValue|
 */
export function inputsFromApiMargin(args: {
  q: number;
  entry: number;
  virtualQuoteUsd: number;
  positionValueUsd: number;
  positionMaintenanceUsd: number;
  subEffectiveCollateralUsd: number;
  subMaintenanceUsd: number;
  upnlFactor?: number;
}): PositionMarginInputs {
  const upnl = args.positionValueUsd + args.virtualQuoteUsd;
  const k = args.upnlFactor ?? 1;
  const discounted = upnl > 0 ? k * upnl : upnl;
  return {
    q: args.q,
    entry: args.entry,
    m: Math.abs(args.positionValueUsd) > 0 ? args.positionMaintenanceUsd / Math.abs(args.positionValueUsd) : 0,
    upnlFactor: k,
    collateralOther: args.subEffectiveCollateralUsd - discounted,
    maintenanceOther: args.subMaintenanceUsd - args.positionMaintenanceUsd,
  };
}

/** Plan §2.3 fallback for a single-position USDC-only subaccount (funding folded into collateral). */
export function singlePositionLiq(q: number, entry: number, collateralUsd: number, m: number): number | null {
  return liquidationPrice({ q, entry, m, collateralOther: collateralUsd, maintenanceOther: 0 });
}

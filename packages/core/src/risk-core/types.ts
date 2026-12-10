// Venue-neutral position model the cockpit renders. Numbers are plain USD floats (display only);
// the exact bigint inputs stay in the venue modules for later what-if/write packages.
import type { LiqCost } from "./liqCost.ts";

export type Venue = "jupiter" | "phoenix" | "gmtrade" | "hyperliquid";
export type Side = "long" | "short";
/** Exposed as data-state on rows (design contract): safe | risk | liquidated | unknown. */
export type RiskState = "safe" | "risk" | "liquidated" | "unknown";

/** How the hourly carry figure was obtained. */
export type BurnMethod =
  | "measured" //  Jupiter: Δ cumulativeInterestRate over a real window (assumption-free)
  | "instant" //   Jupiter: jump-rate curve at current utilisation ("≈")
  | "last-hour" // Phoenix: funding actually paid/received in the last settled hour
  | "funding-now" // Hyperliquid: size x oracle price x the current hour's funding rate ("≈")
  | "none";

export interface UnifiedPosition {
  id: string;
  venue: Venue;
  market: string;
  side: Side;
  sizeUsd: number;
  /** Jupiter: position collateral. Phoenix: null (margin is per subaccount, see `account`). */
  collateralUsd: number | null;
  entryPrice: number;
  markPrice: number | null;
  pnlUsd: number | null;
  liquidationPrice: number | null;
  /** Fraction of the mark the price must move against the position to liquidate it (> 0 = safe). */
  distance: number | null;
  state: RiskState;
  /** Positive = cost per hour, negative = income per hour. */
  burnPerHourUsd: number | null;
  burnMethod: BurnMethod;
  /** Human-readable source/explanation lines for the row. */
  notes: string[];
  /** Phoenix: "cross" or "isolated #n"; Jupiter: collateral token. */
  account: string;
  /** GMTrade: computed from public docs and chain data, not yet checked against GMTrade's own numbers (docs/gmtrade.md).
   *  Hyperliquid: a portfolio-margin account, whose liquidation follows the account's margin ratio (docs/hyperliquid.md). */
  unverified?: boolean;
  /** Why the row is unverified (the badge's tooltip). */
  unverifiedWhy?: string;
  /** Hyperliquid: where to manage the position (read-only here; no action button). */
  venueLink?: string;
  /** GMTrade: `state` is "unknown" only because an unverified row is never shown as Safe; the distance is still real,
   *  so alerts keep using it (a stale or unpriced row does not have this flag). */
  riskUnverified?: boolean;
  /** What a liquidation would cost at the liquidation price (an estimate; ./liqCost.ts). */
  liqCost?: LiqCost | null;
}

export const RISK_THRESHOLD = 0.1; // distance below 10% => "risk"

export function riskState(distance: number | null): RiskState {
  if (distance === null || !Number.isFinite(distance)) return "unknown";
  if (distance <= 0) return "liquidated";
  return distance < RISK_THRESHOLD ? "risk" : "safe";
}

// What an action does to a Hyperliquid position's liquidation price (docs/hyperliquid-actions.md "Preview math").
// Hyperliquid's formula (docs: trading/liquidations, recomputed in docs/hyperliquid.md):
//   liq = mark − side x margin_available / |size| / (1 − l x side),   l = maintenance rate of the tier, side = ±1
// We do not rebuild margin_available from the account (unified, HIP-3 and cross accounts differ); we take it back out
// of Hyperliquid's own liquidation price for this position, then move it by what the action changes:
//   add margin  (isolated: updateIsolatedMargin; cross: more USDC in the perps account)  m' = m + amount
//   reduce, cross     the closed part frees its maintenance margin and pays the taker fee   m' = m + (l − fee) x mark x closed
//   reduce, isolated  margin and maintenance shrink with the size (our model, unverified)  m' = m x kept / size − fee x mark x closed
// Cross results assume the account's other positions stay where they are (as Hyperliquid's own price does).
import type { Side } from "../../risk-core/types.ts";

/** Hyperliquid's base taker rate (docs: fees), used when the account's own rate is not read. */
export const BASE_TAKER = 0.00045;

export interface HlPos {
  side: Side;
  /** |szi| in coins. */
  size: number;
  /** positionValue / |szi|: the price Hyperliquid liquidates on. */
  mark: number;
  /** Hyperliquid's liquidationPx, or null (no price of this market alone liquidates it). */
  liq: number | null;
  /** Maintenance margin rate at the liquidation price's tier: 1 / (2 x tier max leverage). */
  l: number;
  margin: "cross" | "isolated";
}

export interface HlAfter {
  liq: number | null;
  distance: number | null;
  /** Position size left. 0 = closed. */
  size: number;
}

const sgn = (s: Side) => (s === "long" ? 1 : -1);
export const distanceOf = (side: Side, mark: number, liq: number | null): number | null => (liq === null || !(mark > 0) ? null : (sgn(side) * (mark - liq)) / mark);

/** margin_available implied by Hyperliquid's liquidation price; null when there is none. */
export function marginAvailable(p: HlPos): number | null {
  if (p.liq === null || !(p.size > 0)) return null;
  const s = sgn(p.side);
  return s * (p.mark - p.liq) * p.size * (1 - p.l * s);
}

/** Liquidation price for a margin_available `m` and size; null when the position is gone or m makes no sense. */
export function liqFor(p: Pick<HlPos, "side" | "mark" | "l">, m: number, size: number): number | null {
  if (!(size > 0)) return null;
  const s = sgn(p.side);
  const liq = p.mark - (s * m) / size / (1 - p.l * s);
  return liq > 0 ? liq : null;
}

export function afterAdd(p: HlPos, usd: number): HlAfter {
  const m = marginAvailable(p);
  if (m === null) return { liq: null, distance: null, size: p.size };
  const liq = liqFor(p, m + usd, p.size);
  return { liq, distance: distanceOf(p.side, p.mark, liq), size: p.size };
}

/** Close `closed` coins with taker fee rate `fee` (fraction of notional). */
export function afterReduce(p: HlPos, closed: number, fee: number): HlAfter {
  const kept = Math.max(0, p.size - closed);
  if (kept <= 0) return { liq: null, distance: null, size: 0 };
  const m = marginAvailable(p);
  if (m === null) return { liq: null, distance: null, size: kept };
  const feeUsd = fee * p.mark * closed;
  const m2 = p.margin === "cross" ? m + p.l * p.mark * closed - feeUsd : (m * kept) / p.size - feeUsd;
  const liq = liqFor(p, m2, kept);
  return { liq, distance: distanceOf(p.side, p.mark, liq), size: kept };
}

/** USD of margin that brings the distance to `target`; 0 when already there; null without a liquidation price. */
export function addForDistance(p: HlPos, target: number): number | null {
  const m = marginAvailable(p);
  if (m === null) return null;
  const s = sgn(p.side);
  const need = target * p.mark * (1 - p.l * s) * p.size - m;
  return need > 0 ? need : 0;
}

/**
 * Coins to close so a CROSS position reaches `target` distance: kept = (m + (l − f) x mark x size) / (mark x (d x k + l − f)),
 * k = 1 − l x side. Returns the whole size when even closing all but nothing would not reach it, 0 when already there,
 * null for isolated positions (reducing them barely moves the price) or without a liquidation price.
 */
export function reduceForDistance(p: HlPos, target: number, fee: number): number | null {
  if (p.margin !== "cross") return null;
  const m = marginAvailable(p);
  if (m === null) return null;
  const now = distanceOf(p.side, p.mark, p.liq);
  if (now !== null && now >= target) return 0;
  const k = 1 - p.l * sgn(p.side);
  const den = p.mark * (target * k + p.l - fee);
  if (!(den > 0)) return p.size;
  const kept = (m + (p.l - fee) * p.mark * p.size) / den;
  if (!(kept > 0)) return p.size;
  return Math.min(p.size, Math.max(0, p.size - kept));
}

/** The worst price an IOC reduce may fill at: `bound` (fraction) away from the mark against the position. */
export const boundPrice = (side: Side, mark: number, bound: number): number => (side === "long" ? mark * (1 - bound) : mark * (1 + bound));

/** Price bounds offered for a reduce (fraction of the mark). Default 1%. */
export const BOUNDS = [0.005, 0.01, 0.02, 0.03] as const;
export const DEFAULT_BOUND = 0.01;
export const MAX_BOUND = 0.03;

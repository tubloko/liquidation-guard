// B5 what-if: every position's PnL, margin buffer, distance and status at a hypothetical price. Pure, float USD,
// no I/O, so the slider can call it on every input event (no network on drag).
//
// The slider moves ONE underlying by a fraction `move` of its mark; each position is evaluated at its own venue's
// mark x (1 + move) (Jupiter and Phoenix marks differ by a few cents). Phoenix: other markets in the same
// subaccount are held at their current mark (phoenixMath.marginBuffer), and the UI says so.
//
// Jupiter (plan §2.2): liquidated iff P <= liq (long) / P >= liq (short).
//   PnL(P)    = size x (P - entry)/entry (sign flipped for shorts) - (close fee + borrow fee)
//   buffer(P) = collateral + PnL_beforeFees(P) - maxLoss,  maxLoss = size/maxLeverage + close fee + borrow fee
//   buffer(liq) = 0 by construction of the liquidation price (tested on fixtures).
// Phoenix: PnL(P) = q x (P - entry); buffer(P) = equity - maintenance margin of the subaccount (phoenixMath).
import { marginBuffer, type PositionMarginInputs } from "./phoenixMath";
import { riskState, type RiskState, type Side, type Venue } from "./types";
import type { MarketMap } from "../data/mapSchema";
import { aheadInQueue, sumInRange, type SideSum } from "../data/queries";

export type WhatIfModel =
  | { kind: "jupiter"; collateralUsd: number; maxLossUsd: number; feesUsd: number }
  | { kind: "phoenix"; inputs: PositionMarginInputs }
  /** GMTrade (lib/gmtrade/math.ts): equity = collateral (scaled with the price when it is the index token, `linkedRef`
   *  = the price it was valued at) + tokens x P - size (long; sign flipped for shorts) - fees; liquidated at
   *  equity = threshold. Fees are held at their current value while dragging. */
  | { kind: "gmtrade"; tokens: number; sizeUsd: number; collateralUsd: number; linkedRef: number | null; feesUsd: number; thresholdUsd: number };

export interface WhatIfPosition {
  id: string;
  venue: Venue;
  /** Underlying, e.g. "SOL" (Phoenix "SOL-PERP" style symbols are normalised by `baseSymbol`). */
  underlying: string;
  label: string;
  side: Side;
  sizeUsd: number;
  entry: number;
  mark: number;
  /** Liquidation price at the current state; null = no positive price liquidates it (or unknown, see liqUnknown). */
  liq: number | null;
  /** The venue could not say whether / where it liquidates: state is "unknown" at every price, never "safe". */
  liqUnknown?: boolean;
  /** Not verified against the venue yet (GMTrade): a "safe" result is shown as "unknown". */
  neverSafe?: boolean;
  model: WhatIfModel;
}

export interface WhatIfResult {
  id: string;
  price: number;
  pnlUsd: number;
  /** Equity above the liquidation threshold, USD (<= 0 = liquidatable). */
  bufferUsd: number;
  /** Distance from `price` to the liquidation price as a fraction of `price` (> 0 = safe). */
  distance: number | null;
  state: RiskState;
  liquidated: boolean;
}

export const baseSymbol = (s: string) => s.toUpperCase().replace(/[-_/]?(PERP|USD|USDC)$/i, "");

export function isLiquidatedAt(side: Side, liq: number | null, price: number): boolean {
  if (liq === null) return false;
  return side === "long" ? price <= liq : price >= liq;
}

export function distanceAt(side: Side, price: number, liq: number | null): number | null {
  if (liq === null || !(price > 0)) return null;
  return side === "long" ? (price - liq) / price : (liq - price) / price;
}

export function pnlBeforeFees(side: Side, sizeUsd: number, entry: number, price: number): number {
  if (!(entry > 0)) return 0;
  const move = (price - entry) / entry;
  return sizeUsd * (side === "long" ? move : -move);
}

export function priceAt(p: Pick<WhatIfPosition, "mark">, move: number): number {
  return p.mark * (1 + move);
}

export function evaluate(p: WhatIfPosition, move: number): WhatIfResult {
  const price = priceAt(p, move);
  let pnl: number, buffer: number;
  if (p.model.kind === "jupiter") {
    const before = pnlBeforeFees(p.side, p.sizeUsd, p.entry, price);
    pnl = before - p.model.feesUsd;
    buffer = p.model.collateralUsd + before - p.model.maxLossUsd;
  } else if (p.model.kind === "gmtrade") {
    const g = p.model;
    const before = p.side === "long" ? g.tokens * price - g.sizeUsd : g.sizeUsd - g.tokens * price;
    const coll = g.linkedRef ? (g.collateralUsd * price) / g.linkedRef : g.collateralUsd;
    pnl = before - g.feesUsd;
    buffer = coll + before - g.feesUsd - g.thresholdUsd;
  } else {
    pnl = p.model.inputs.q * (price - p.model.inputs.entry);
    buffer = marginBuffer(p.model.inputs, price);
  }
  const liquidated = isLiquidatedAt(p.side, p.liq, price);
  const distance = distanceAt(p.side, price, p.liq);
  const raw: RiskState = liquidated ? "liquidated" : p.liq === null ? (p.liqUnknown ? "unknown" : "safe") : riskState(distance);
  const state: RiskState = p.neverSafe && raw === "safe" ? "unknown" : raw;
  return { id: p.id, price, pnlUsd: pnl, bufferUsd: buffer, distance, state, liquidated };
}

/** The slider move at which a position liquidates (liq / mark - 1), or null. */
export function liqMove(p: Pick<WhatIfPosition, "liq" | "mark">): number | null {
  return p.liq === null || !(p.mark > 0) ? null : p.liq / p.mark - 1;
}

/** Positions liquidated at `move`, in the order they die as the price travels from the mark to the slider. */
export function liquidationOrder(ps: WhatIfPosition[], move: number): WhatIfPosition[] {
  return ps
    .filter((p) => isLiquidatedAt(p.side, p.liq, priceAt(p, move)))
    .sort((a, b) => Math.abs(liqMove(a)!) - Math.abs(liqMove(b)!));
}

/** First position to die when the price falls (down) / rises (up), with its move. */
export function firstToDie(ps: WhatIfPosition[], dir: "down" | "up"): { p: WhatIfPosition; move: number } | null {
  let best: { p: WhatIfPosition; move: number } | null = null;
  for (const p of ps) {
    const m = liqMove(p);
    if (m === null) continue;
    if (dir === "down" ? !(m < 0 && p.side === "long") : !(m > 0 && p.side === "short")) continue;
    if (!best || Math.abs(m) < Math.abs(best.move)) best = { p, move: m };
  }
  return best;
}

/** Slider half-range: covers every liquidation price of the market with headroom; at least 20%, at most 90%. */
export function sliderRange(ps: WhatIfPosition[]): number {
  const m = Math.max(0, ...ps.map((p) => Math.abs(liqMove(p) ?? 0)));
  return Math.min(0.9, Math.max(0.2, Math.ceil(m * 1.25 * 20) / 20));
}

/** One side's positions (from the market map) whose liquidation price lies between prices a and b (either order). */
export function mapBetween(m: MarketMap, side: Side, a: number, b: number): SideSum {
  const r = sumInRange(m, Math.min(a, b), Math.max(a, b));
  return side === "long" ? r.long : r.short;
}

/**
 * The slider's "Liquidates before you" / "Liquidated with you" figure for a position liquidated at `liq` when the
 * price is at `price`: same-side open interest liquidated before it, counted by the SAME function as the positions
 * table (aheadInQueue), starting from `price` (or from the mark once `price` is past `liq`). At price = mark it is
 * exactly the table's number.
 */
export function liquidatesBefore(m: MarketMap, side: Side, mark: number, liq: number, price: number): SideSum & { beyond: boolean } {
  const beyond = side === "long" ? price <= liq : price >= liq;
  return { ...aheadInQueue(m, side, beyond ? mark : price, liq), beyond };
}

/**
 * Cascade from the market map: value liquidated if the price moves from `mark` to `price`
 * (longs when it falls, shorts when it rises).
 */
export function cascade(m: MarketMap, mark: number, price: number): { side: Side; sum: SideSum } {
  return price < mark ? { side: "long", sum: mapBetween(m, "long", price, mark) } : { side: "short", sum: mapBetween(m, "short", mark, price) };
}

// ---- adapters from the venue reads -------------------------------------------------------------------------------
import type { JupiterPosition } from "../jupiter/positions";
import type { PhoenixPosition } from "../phoenix/client";

export function whatIfFromJupiter(p: JupiterPosition, mark: number): WhatIfPosition {
  return {
    id: `jup:${p.pubkey}`,
    venue: "jupiter",
    underlying: p.market,
    label: `Jupiter ${p.market} ${p.side === "long" ? "Long" : "Short"}`,
    side: p.side,
    sizeUsd: p.sizeUsd,
    entry: p.entryPrice,
    mark,
    liq: p.liquidationPrice > 0 ? p.liquidationPrice : null,
    model: { kind: "jupiter", collateralUsd: p.collateralUsd, maxLossUsd: p.maxLossUsd, feesUsd: p.closeFeeUsd + p.borrowFeeUsd },
  };
}

export function whatIfFromPhoenix(p: PhoenixPosition): WhatIfPosition | null {
  if (p.markPriceUsd === null || !(p.markPriceUsd > 0)) return null;
  return {
    id: `phx:${p.subaccountIndex}:${p.symbol}`,
    venue: "phoenix",
    underlying: baseSymbol(p.symbol),
    label: `Phoenix ${p.symbol} ${p.side === "long" ? "Long" : "Short"} (${p.isolated ? `isolated #${p.subaccountIndex}` : "cross"})`,
    side: p.side,
    sizeUsd: p.notionalUsd,
    entry: p.entryPriceUsd,
    mark: p.markPriceUsd,
    liq: p.liquidationPriceUsd,
    liqUnknown: p.liqKind === "unknown",
    model: { kind: "phoenix", inputs: p.mathInputs },
  };
}

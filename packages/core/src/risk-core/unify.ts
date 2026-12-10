// Pure mapping from venue reads to the cockpit's UnifiedPosition. No I/O.
import type { JupiterPosition } from "../jupiter/positions.ts";
import type { PhoenixPosition } from "../phoenix/trader.ts";
import type { CustodySymbol } from "../jupiter/constants.ts";
import { riskState, type UnifiedPosition } from "./types.ts";
import { jupiterLiqCost, phoenixLiqCost } from "./liqCost.ts";

export function distance(side: "long" | "short", mark: number | null, liq: number | null): number | null {
  if (mark === null || liq === null || !(mark > 0)) return null;
  return side === "long" ? (mark - liq) / mark : (liq - mark) / mark;
}

export function pnlUsd(side: "long" | "short", sizeUsd: number, entry: number, mark: number | null): number | null {
  if (mark === null || !(entry > 0)) return null;
  const move = (mark - entry) / entry;
  return sizeUsd * (side === "long" ? move : -move);
}

/**
 * measuredRates: fraction x1e9 per hour per collateral custody, from a real Δ cumulativeInterestRate window.
 * When missing for a custody, the instant (≈) jump-rate figure is used.
 */
export function unifyJupiter(
  p: JupiterPosition,
  mark: number | null,
  measuredRates: Partial<Record<CustodySymbol, { rate: number; windowMin: number }>> = {},
  source: "chain" | "api" = "chain",
): UnifiedPosition {
  const d = distance(p.side, mark, p.liquidationPrice);
  const m = measuredRates[p.collateral];
  const notes: string[] = [];
  let burn: number | null = null;
  let method: UnifiedPosition["burnMethod"] = "none";
  if (m) {
    burn = p.sizeUsd * (m.rate / 1e9);
    method = "measured";
    notes.push(`Carry measured from the ${p.collateral} custody's borrow index over ${Math.round(m.windowMin)} min.`);
  } else if (p.instantBurnUsdH !== null) {
    burn = p.instantBurnUsdH;
    method = "instant";
    notes.push("Carry ≈ borrow rate at current utilisation (measured value appears after a 5 min window).");
  }
  notes.push(
    source === "chain"
      ? "Liquidation price computed from on-chain accounts (fees and borrow projected to now)."
      : "RPC unavailable: liquidation price from perps-api.jup.ag.",
  );
  // PnL after the fees that would be charged on close, matching the liquidation math.
  const pnl = pnlUsd(p.side, p.sizeUsd, p.entryPrice, mark);
  return {
    id: `jup:${p.pubkey}`,
    venue: "jupiter",
    market: p.market,
    side: p.side,
    sizeUsd: p.sizeUsd,
    collateralUsd: p.collateralUsd,
    entryPrice: p.entryPrice,
    markPrice: mark,
    pnlUsd: pnl === null ? null : pnl - p.borrowFeeUsd - p.closeFeeUsd,
    liquidationPrice: p.liquidationPrice > 0 ? p.liquidationPrice : null,
    distance: d,
    state: riskState(d),
    burnPerHourUsd: burn,
    burnMethod: method,
    notes,
    account: `${p.collateral} collateral`,
    liqCost: jupiterLiqCost(p),
  };
}

export function unifyPhoenix(p: PhoenixPosition, funding: { costUsdH: number } | null): UnifiedPosition {
  const mark = p.markPriceUsd;
  const d = distance(p.side, mark, p.liquidationPriceUsd);
  const notes: string[] = ["Liquidation price from Phoenix trader state (equal to the program's Hawkeye value in spike SP3)."];
  if (p.riskNote) notes.push(p.riskNote);
  if (p.liqKind === "none") notes.push("No positive price liquidates this subaccount on this market alone.");
  if (p.liqKind === "unknown") notes.push("Liquidation risk unknown: shown as Unknown, never as Safe.");
  if (funding) notes.push("Carry = funding paid (+) or received (−) in the last settled hour.");
  return {
    id: `phx:${p.subaccountIndex}:${p.symbol}`,
    venue: "phoenix",
    market: p.symbol,
    side: p.side,
    sizeUsd: p.notionalUsd,
    collateralUsd: null,
    entryPrice: p.entryPriceUsd,
    markPrice: mark,
    pnlUsd: pnlUsd(p.side, p.notionalUsd === 0 ? 0 : Math.abs(p.size) * p.entryPriceUsd, p.entryPriceUsd, mark),
    liquidationPrice: p.liquidationPriceUsd,
    distance: p.liqKind === "price" ? d : null,
    // Fail closed: only an explicit "no liquidation price" from a healthy subaccount is Safe without a distance.
    state: p.liqKind === "none" ? "safe" : p.liqKind === "unknown" ? "unknown" : riskState(d),
    burnPerHourUsd: funding ? funding.costUsdH : null,
    burnMethod: funding ? "last-hour" : "none",
    notes,
    account: p.isolated ? `isolated #${p.subaccountIndex}` : "cross",
    liqCost: phoenixLiqCost(),
  };
}

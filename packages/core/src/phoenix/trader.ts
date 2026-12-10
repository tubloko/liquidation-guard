// Phoenix perps trader state, parsed from Phoenix's public API JSON (GET /v1/trader/state/{authority}): positions,
// subaccounts and the liquidation price from the API's own margin block (`snapshot.subaccounts[i].margin.positions[sym]
// .liquidationPrice`, present since Rise 0.10.0 / API 2026-11-30); ../risk-core/phoenixMath.ts gives the same number in
// closed form for the what-if slider. Pure (no I/O): fetch the JSON yourself and pass it in.
import { inputsFromApiMargin, liquidationPrice, type PositionMarginInputs } from "../risk-core/phoenixMath.ts";

type Amt = { value: number | string; decimals: number; ui: string };
const usd = (a?: Amt | null): number => (a ? Number(a.value) / 10 ** a.decimals : 0);

export interface PhoenixPosition {
  subaccountIndex: number;
  isolated: boolean; // subaccount 0 = cross; > 0 = isolated (Phoenix docs)
  symbol: string;
  side: "long" | "short";
  size: number; // signed base units
  entryPriceUsd: number;
  markPriceUsd: number | null; // positionValue / size
  notionalUsd: number;
  maintenanceMarginUsd: number;
  /** API value; null = no positive liquidation price OR unknown: see `liqKind`. */
  liquidationPriceUsd: number | null;
  /**
   * "price": the API gave a positive liquidation price. "none": the API explicitly says no positive price liquidates it
   * (negative value) and the subaccount is healthy. "unknown": margin block missing, marginError set, or a non-healthy
   * risk state without a price. Only "none" may be shown as safe without a distance (fail closed).
   */
  liqKind: "price" | "none" | "unknown";
  /** Why the risk is unknown / the API's own warning (marginError, riskState), for the row notes. */
  riskNote?: string;
  /** Our closed form from the same margin block (cross-check / what-if). */
  liquidationPriceLocalUsd: number | null;
  mathInputs: PositionMarginInputs;
}

export interface PhoenixSubaccount {
  subaccountIndex: number;
  collateralUsd: number;
  spotCollateral: { symbol: string; amount: number }[];
  effectiveCollateralUsd: number;
  maintenanceMarginUsd: number;
  riskState?: string;
  riskTier?: string;
  marginError?: string;
}

export interface PhoenixAccount {
  authority: string;
  slot: number;
  subaccounts: PhoenixSubaccount[];
  positions: PhoenixPosition[];
}

/** Pure parser of GET /v1/trader/state/{authority} (unit-tested on recorded fixtures). */
export function parseTraderState(raw: any, authority: string, upnlFactors?: Record<string, number>): PhoenixAccount {
  const subaccounts: PhoenixSubaccount[] = [];
  const positions: PhoenixPosition[] = [];
  for (const s of raw.snapshot?.subaccounts ?? []) {
    const mg = s.margin;
    subaccounts.push({
      subaccountIndex: s.subaccountIndex,
      collateralUsd: Number(s.collateral ?? 0) / 1e6,
      spotCollateral: (s.spotCollaterals ?? [])
        .filter((c: any) => c.balance !== "0")
        .map((c: any) => ({ symbol: c.symbol, amount: Number(c.balance) / 10 ** c.decimals })),
      effectiveCollateralUsd: usd(mg?.effectiveCollateral),
      maintenanceMarginUsd: usd(mg?.maintenanceMargin),
      riskState: mg?.riskState,
      riskTier: mg?.riskTier,
      marginError: s.marginError,
    });
    for (const p of s.positions ?? []) {
      const pm = mg?.positions?.[p.symbol];
      const positionValue = usd(pm?.positionValue);
      const entry = Number(p.entryPriceUsd);
      // base units: |virtualQuote| / entry is exact enough; sign from basePositionLots
      const virtualQuoteUsd = Number(p.virtualQuotePositionLots) / 1e6;
      const sign = BigInt(p.basePositionLots) >= 0n ? 1 : -1;
      const size = entry > 0 ? (sign * Math.abs(virtualQuoteUsd)) / entry : 0;
      const liq = pm?.liquidationPrice;
      const apiLiq = liq == null ? null : Number(liq.value) < 0 ? null : usd(liq);
      const healthy = mg?.riskState === "healthy";
      const liqKind: PhoenixPosition["liqKind"] = s.marginError || liq == null || !Number.isFinite(Number(liq.value))
        ? "unknown"
        : Number(liq.value) < 0
          ? healthy ? "none" : "unknown"
          : "price";
      const riskNote = s.marginError
        ? `Phoenix margin error: ${String(s.marginError).slice(0, 120)}`
        : liq == null
          ? "Phoenix returned no margin data for this position."
          : mg?.riskState && !healthy
            ? `Phoenix risk state: ${mg.riskState}`
            : undefined;
      const mathInputs = inputsFromApiMargin({
        q: size,
        entry,
        virtualQuoteUsd,
        positionValueUsd: positionValue,
        positionMaintenanceUsd: usd(pm?.maintenanceMargin),
        subEffectiveCollateralUsd: usd(mg?.effectiveCollateral),
        subMaintenanceUsd: usd(mg?.maintenanceMargin),
        upnlFactor: upnlFactors?.[p.symbol] ?? 1,
      });
      positions.push({
        subaccountIndex: s.subaccountIndex,
        isolated: s.subaccountIndex !== 0,
        symbol: p.symbol,
        side: sign > 0 ? "long" : "short",
        size,
        entryPriceUsd: entry,
        markPriceUsd: size !== 0 && pm ? positionValue / size : null,
        notionalUsd: Math.abs(positionValue),
        maintenanceMarginUsd: usd(pm?.maintenanceMargin),
        liquidationPriceUsd: liqKind === "price" ? apiLiq : null,
        liqKind,
        riskNote,
        liquidationPriceLocalUsd: pm ? liquidationPrice(mathInputs) : null,
        mathInputs,
      });
    }
  }
  return { authority: raw.authority ?? authority, slot: raw.slot, subaccounts, positions };
}

export interface PhoenixLiquidationEvent {
  timestamp: number;
  signature: string;
  symbol: string;
  subaccountIndex: number;
  side: string;
  size: string;
  price: string;
  role: string;
  ixName: string;
  positionClosed: boolean;
}

export interface FundingHourlyEvent {
  timestamp: number;
  symbol: string;
  fundingPayment: string; // USD, signed: negative = paid by the trader
  fundingRatePercentage: string;
  positionSize: string;
  positionSide: "Long" | "Short" | string;
}

/**
 * Last settled hour's funding for one position, as a cost per hour (positive = paid, negative = received).
 * Matches the newest hour's event by symbol + side, preferring the one whose size equals |size|.
 * Checked 2026-12-01: payment = -(size x fundingAmountPerUnit) for a long (e.g. 0.1156 x 0.76 = 0.0879).
 */
export function lastHourFundingCost(events: FundingHourlyEvent[], symbol: string, side: "long" | "short", size: number): { costUsdH: number; timestamp: number } | null {
  const same = events.filter((e) => e.symbol === symbol && e.positionSide.toLowerCase() === side);
  if (same.length === 0) return null;
  const newest = Math.max(...same.map((e) => e.timestamp));
  const hour = same.filter((e) => e.timestamp === newest);
  const exact = hour.find((e) => Math.abs(Number(e.positionSize) - Math.abs(size)) <= 1e-9 + Math.abs(size) * 1e-6);
  const pick = exact ? [exact] : hour;
  const paid = pick.reduce((s, e) => s + Number(e.fundingPayment), 0);
  return { costUsdH: -paid, timestamp: newest };
}

// Hyperliquid positions in the cockpit: rows in the shared perps row model (tagged by wallet, ids scoped by wallet), the
// alert items and the per-wallet summary. Pure (docs/hyperliquid.md).
//
//   liquidation price  Hyperliquid's own `liquidationPx` (clearinghouseState). It is the docs' formula
//                      liq = price − side x margin_available / |size| / (1 − l x side) with the account's real margin
//                      (cross: account value − maintenance margin; a unified account's whole balance of the collateral
//                      token; isolated: the position's margin), recomputed in scripts/hyperliquid-check.ts.
//   mark               positionValue / |size| of the same answer: Hyperliquid liquidates on the mark price.
//   distance           (mark − liq) / mark for longs, (liq − mark) / mark for shorts, like every other venue.
//   no liq. price      null = no price of this market alone liquidates it (others held where they are): Safe, no
//                      distance, like Phoenix's "none".
//   portfolio margin   the account is liquidated on its portfolio margin ratio (> 0.95), which also moves with spot
//                      collateral and borrows: the row keeps Hyperliquid's per-market price but is never shown as Safe.
//   Burn / h           size x oracle price x the current hour's funding rate (≈; Hyperliquid pays funding hourly on
//                      the oracle price), + = paid.
import type { CockpitRow } from "../multi/merge";
import { scopedId, STALE_NOTE } from "../multi/merge";
import { venueStale, type VenueState } from "../multi/loader";
import { distance, pnlUsd } from "@kroklabs/core/risk-core/unify";
import { riskState } from "@kroklabs/core/risk-core/types";
import { hyperliquidLiqCost } from "@kroklabs/core/risk-core/liqCost";
import type { WalletTag, WalletSummary, WalletLoad } from "../watchlist/types";
import type { Watched } from "../alerts/crossing";
import { fmtPrice } from "../format";
import type { HlPosition, MarginTier } from "./api";
import type { HlReadPosition, HlWallet } from "@kroklabs/core/hyperliquid/wallet";
import type { HlPos } from "@kroklabs/core/hyperliquid/act/math";

export const HL_APP = "https://app.hyperliquid.xyz";
/** Where the position is managed: the market's trade page (HIP-3 names keep their dex prefix). */
export const tradeUrl = (coin: string) => `${HL_APP}/trade/${encodeURIComponent(coin)}`;
export const explorerUrl = (address: string) => `${HL_APP}/explorer/address/${address}`;

/** "NVDA" from "xyz:NVDA". */
export const marketOf = (coin: string) => coin.slice(coin.indexOf(":") + 1);
/** Position id inside the wallet: "hl:BTC", "hl:xyz:NVDA" (one position per market per account). */
export const hlId = (coin: string) => `hl:${coin}`;

/**
 * Maintenance margin of a position worth `ntl` USD (docs: trading/margin-tiers): rate = 1 / (2 x max leverage of the
 * tier), minus the tier's deduction, so the total is continuous in the position value.
 */
export function maintenanceMargin(ntl: number, tiers: MarginTier[]): { mm: number; rate: number } {
  if (!tiers.length || !(ntl >= 0)) return { mm: NaN, rate: NaN };
  let ded = 0, prevRate = 0, rate = 1 / (2 * tiers[0].maxLeverage), d = 0;
  tiers.forEach((t, i) => {
    const r = 1 / (2 * t.maxLeverage);
    if (i > 0) ded += t.lowerBound * (r - prevRate);
    if (ntl >= t.lowerBound) {
      rate = r;
      d = ded;
    }
    prevRate = r;
  });
  return { mm: ntl * rate - d, rate };
}

/** Hyperliquid's numbers for one position, as the action preview math takes them (the sheet's fresh read and the
 *  de-risk line use this one function). */
export function hlPos(p: HlPosition, tiers: MarginTier[]): HlPos {
  const size = Math.abs(p.szi);
  const mark = p.positionValue / size;
  const liq = p.liquidationPx !== null && p.liquidationPx > 0 ? p.liquidationPx : null;
  const l = maintenanceMargin((liq ?? mark) * size, tiers).rate;
  return { side: p.szi > 0 ? "long" : "short", size, mark, liq, l: Number.isFinite(l) ? l : 1 / (2 * p.maxLeverage), margin: p.marginMode };
}

export const PM_WHY = "Portfolio margin: Hyperliquid liquidates on the account's margin ratio, so this price is an estimate";

export function hyperliquidRow(owner: string, p: HlReadPosition, w: Pick<HlWallet, "spot">, stale: boolean, tag?: WalletTag): CockpitRow {
  const side = p.szi > 0 ? "long" : "short";
  const size = Math.abs(p.szi);
  const mark = size > 0 && p.positionValue > 0 ? p.positionValue / size : null;
  const liq = p.liquidationPx !== null && p.liquidationPx > 0 ? p.liquidationPx : null;
  const d = liq === null ? null : distance(side, mark, liq);
  const pm = !!w.spot?.portfolioMargin;
  const notes: string[] = ["Liquidation price from Hyperliquid's account state (clearinghouseState); distance on the mark price, which Hyperliquid liquidates on."];
  if (p.marginMode === "cross") notes.push("Cross margin: this price assumes the account's other positions stay where they are.");
  if (liq === null) notes.push("No price of this market alone liquidates this position.");
  if (pm) notes.push(`${PM_WHY}${w.spot?.portfolioMarginRatio !== null && w.spot?.portfolioMarginRatio !== undefined ? ` (ratio now ${(w.spot.portfolioMarginRatio * 100).toFixed(1)}%, liquidated above 95%)` : ""}.`);
  if (p.dex) notes.push(`HIP-3 market on the "${p.dex}" perp dex.`);
  const a = p.asset;
  const burn = a?.funding !== null && a?.funding !== undefined && a.oraclePx !== null ? p.szi * a.oraclePx * a.funding : null;
  if (burn !== null) notes.push("Burn / h ≈ size x oracle price x this hour's funding rate (+ = paid).");
  let state = liq === null ? (mark === null ? "unknown" : "safe") : riskState(d);
  const riskUnverified = pm && !stale && state === "safe";
  if (riskUnverified) state = "unknown";
  if (stale) state = "unknown";
  // Liquidation cost at the liquidation price: maintenance margin of the position valued there.
  const tiers = a?.tiers ?? [{ lowerBound: 0, maxLeverage: p.maxLeverage }];
  const atLiq = liq !== null ? size * liq : null;
  return {
    id: scopedId(owner, hlId(p.coin)),
    venueId: hlId(p.coin),
    owner,
    wallet: tag,
    ahead: null,
    venue: "hyperliquid",
    market: marketOf(p.coin),
    side,
    sizeUsd: p.positionValue,
    collateralUsd: p.marginMode === "isolated" ? p.marginUsed : null,
    entryPrice: p.entryPx,
    markPrice: mark,
    pnlUsd: Number.isFinite(p.unrealizedPnl) ? p.unrealizedPnl : pnlUsd(side, size * p.entryPx, p.entryPx, mark),
    liquidationPrice: liq,
    distance: d,
    state: state as CockpitRow["state"],
    burnPerHourUsd: burn,
    burnMethod: burn === null ? "none" : "funding-now",
    notes: stale ? [...notes, STALE_NOTE] : notes,
    account: `${p.dex ? `${p.dex} · ` : ""}${p.marginMode} ${p.leverage}x`,
    ...(pm ? { unverified: true, unverifiedWhy: PM_WHY } : null),
    riskUnverified,
    venueLink: tradeUrl(p.coin),
    liqCost: atLiq === null ? null : hyperliquidLiqCost({ sizeUsd: atLiq, maintenanceUsd: maintenanceMargin(atLiq, tiers).mm, cross: p.marginMode === "cross" }),
  };
}

/** One wallet's rows. */
export function hyperliquidRows(owner: string, s: VenueState<HlWallet> | undefined, now: number, tag?: WalletTag): CockpitRow[] {
  const w = s?.data;
  if (!w) return [];
  const stale = venueStale(s!, now);
  return w.positions.map((p) => hyperliquidRow(owner, p, w, stale, tag));
}

/** Alert label: "Hyperliquid BTC long", "Hyperliquid xyz:NVDA short". */
export const hyperliquidLabel = (r: Pick<CockpitRow, "venueId" | "side">) => `Hyperliquid ${r.venueId.slice(3)} ${r.side}`;

/** What the alert engines watch (the distance counts while a portfolio-margin row is held at Unknown, as GMTrade's). */
export function hyperliquidWatched(r: Pick<CockpitRow, "id" | "venueId" | "side" | "state" | "distance" | "riskUnverified" | "liquidationPrice" | "markPrice" | "market">, id = r.id): Watched {
  const known = r.state !== "unknown" || !!r.riskUnverified;
  const liquidated = r.state === "liquidated";
  return {
    id,
    label: hyperliquidLabel(r),
    distance: known && !liquidated ? r.distance : null,
    liquidated,
    unknown: !known,
    detail: liquidated ? "at or past its liquidation price" : r.liquidationPrice !== null ? `liquidates at ${fmtPrice(r.liquidationPrice)}` : "no liquidation price",
    ...(r.markPrice !== null || r.liquidationPrice !== null ? { price: { asset: r.market, mark: r.markPrice, liq: r.liquidationPrice } } : null),
  };
}

/** Per-wallet summary of an EVM wallet (the Solana venues are not read for it). */
export function hyperliquidSummary(s: VenueState<HlWallet> | undefined, rows: CockpitRow[], now: number): WalletSummary {
  const has = s?.data !== undefined;
  const busy = !!s?.inflight || !!s?.queued;
  let load: WalletLoad;
  if (!s || (!has && !s.error)) load = busy ? "loading" : "queued";
  else if (!has) load = busy ? "loading" : "error";
  else load = s.error && venueStale(s, now) ? "stale" : "ready";
  const known = rows.filter((r) => r.distance !== null && r.state !== "unknown").sort((a, b) => a.distance! - b.distance!)[0];
  const burns = rows.filter((r) => r.burnPerHourUsd !== null);
  return {
    load,
    error: s?.error ? `Hyperliquid: ${s.error}` : undefined,
    positions: has ? rows.length : undefined,
    sizeUsd: rows.reduce((t, r) => t + r.sizeUsd, 0),
    closest: known?.distance ?? null,
    unknown: rows.filter((r) => r.state === "unknown").length,
    burnPerHourUsd: burns.length ? burns.reduce((t, r) => t + r.burnPerHourUsd!, 0) : null,
    updatedAt: s?.at,
  };
}

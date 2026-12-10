// GMTrade positions in the cockpit: rows in the shared perps row model (tagged by wallet, ids scoped by wallet), the
// what-if positions and the alert items. Pure. Fail closed: a wallet whose reads keep failing keeps its numbers but
// shows them as Unknown; an unverified row is never Safe (packages/core/src/gmtrade/wallet.ts positionRow).
import type { CockpitRow } from "../multi/merge";
import { scopedId, STALE_NOTE } from "../multi/merge";
import { venueStale, type VenueState } from "../multi/loader";
import { baseSymbol, type WhatIfPosition } from "@kroklabs/core/risk-core/whatIf";
import type { WalletTag } from "../watchlist/types";
import type { Watched } from "../alerts/crossing";
import type { GmtradePosition, GmtradeWallet } from "@kroklabs/core/gmtrade/wallet";

/** "WSOL-USDC" from "SOL/USD[WSOL-USDC]". */
export const poolOf = (marketName: string) => /\[([^\]]+)\]/.exec(marketName)?.[1] ?? "";

export function gmtradeRow(owner: string, p: GmtradePosition, stale: boolean, tag?: WalletTag): CockpitRow {
  const pool = poolOf(p.marketName);
  return {
    id: scopedId(owner, p.id),
    venueId: p.id,
    owner,
    wallet: tag,
    ahead: null,
    venue: "gmtrade",
    market: p.market,
    side: p.side,
    sizeUsd: p.sizeUsd,
    collateralUsd: Number.isFinite(p.collateralUsd) ? p.collateralUsd : null,
    entryPrice: p.entry,
    markPrice: p.mark,
    pnlUsd: p.pnlUsd,
    liquidationPrice: p.liquidationPrice,
    distance: p.distance,
    state: stale ? "unknown" : p.state,
    burnPerHourUsd: p.burnPerHourUsd,
    burnMethod: p.burnMethod,
    notes: stale ? [...p.notes, STALE_NOTE] : p.notes,
    account: `${p.collateralSymbol}${pool ? ` · ${pool} pool` : ""}`,
    unverified: true,
    riskUnverified: !stale && p.riskUnverified,
    liqCost: p.liqCost ?? null,
  };
}

/** One wallet's rows. */
export function gmtradeRows(owner: string, s: VenueState<GmtradeWallet> | undefined, now: number, tag?: WalletTag): CockpitRow[] {
  const w = s?.data;
  if (!w) return [];
  const stale = venueStale(s!, now);
  return w.positions.map((p) => gmtradeRow(owner, p, stale, tag));
}

/** What-if positions (only rows with prices). Never Safe at any slider price while unverified. */
export function gmtradeWhatIf(owner: string, w: GmtradeWallet | undefined): WhatIfPosition[] {
  const out: WhatIfPosition[] = [];
  for (const p of w?.positions ?? []) {
    const v = p.valuation;
    if (!v || !(v.ref > 0)) continue;
    out.push({
      id: scopedId(owner, p.id),
      venue: "gmtrade",
      underlying: baseSymbol(p.market),
      label: `GMTrade ${p.market} ${p.side === "long" ? "Long" : "Short"} (${poolOf(p.marketName) || p.collateralSymbol}, unverified)`,
      side: p.side,
      sizeUsd: v.sizeUsd,
      entry: v.entry,
      // The liquidation-side price (long: min, short: max), the price the rule and `liq` are on.
      mark: v.ref,
      liq: p.liquidationPrice,
      liqUnknown: p.liquidationPrice === null,
      neverSafe: true,
      model: { kind: "gmtrade", tokens: v.tokens, sizeUsd: v.sizeUsd, scaledUsd: v.model.scaledUsd, fixedUsd: v.model.fixedUsd, ref: v.ref, feesUsd: v.fees.total },
    });
  }
  return out;
}

/** Alert label: "GMTrade SOL/USD long (unverified)". */
export const gmtradeLabel = (r: Pick<CockpitRow, "market" | "side">) => `GMTrade ${r.market} ${r.side} (unverified)`;

/**
 * What the alert engines watch: the distance even while the row is held at Unknown only for being unverified (so a
 * position recovering above the line does recover); a stale or unpriced row carries no distance and keeps its state.
 */
export function gmtradeWatched(r: Pick<CockpitRow, "id" | "market" | "side" | "state" | "distance" | "riskUnverified">, id = r.id): Watched {
  const known = r.state !== "unknown" || !!r.riskUnverified;
  const liquidated = r.state === "liquidated";
  return { id, label: gmtradeLabel(r), distance: known && !liquidated ? r.distance : null, liquidated, unknown: !known };
}

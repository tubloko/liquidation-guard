// GMTrade liquidations, from GMTrade's public indexer: each `tradeEvent` with a liquidation fee is the decoded TradeEvent
// of a liquidation transaction (three were compared byte for byte with their transactions, docs/gmtrade.md; clean-room
// rules of that doc kept: no GMTrade / GMX source). Units: USD and prices x 1e20 (per raw token unit). Penalty = the
// liquidation fee (`feesLiquidationFeeAmount`, collateral tokens) x the collateral's min price; size = the position
// size before; move = execution price vs the entry price (size in USD / size in tokens).
import type { LiqEvent } from "./types";

export const GMTRADE_INDEXER = "https://gmx-solana-sqd.squids.live/gmx-solana-base:prod/api/graphql";
export const GMTRADE_FIELDS =
  "id ts flags marketToken user executionPrice beforeSizeInUsd beforeSizeInTokens feesLiquidationFeeAmount pricesLongMin pricesShortMin";

export type GmTradeEvent = Record<string, string>;

/** GraphQL body: the latest liquidations, optionally of one wallet, newest first. */
export function gmtradeQuery(o: { limit: number; user?: string; sinceIso?: string }): string {
  const where = [`feesLiquidationFeeAmount_gt: "0"`];
  if (o.user) where.push(`user_eq: ${JSON.stringify(o.user)}`);
  if (o.sinceIso) where.push(`timestamp_gte: ${JSON.stringify(o.sinceIso)}`);
  const limit = Math.max(1, Math.min(500, Math.floor(o.limit)));
  return JSON.stringify({ query: `{ tradeEvents(limit: ${limit}, orderBy: timestamp_DESC, where: {${where.join(", ")}}) { ${GMTRADE_FIELDS} } }` });
}

const U = 1e20;
/** "SOL/USD[WSOL-USDC]" → "SOL"; "USD/MXN[…]" → "USD/MXN" (the pool part and a /USD quote dropped). */
export const marketLabel = (name: string) => name.split("[")[0].trim().replace(/\/USD$/, "") || "?";
const big = (s: string | undefined): bigint | null => {
  try {
    return s === undefined ? null : BigInt(s);
  } catch {
    return null;
  }
};

/** One indexer row → a LiqEvent; `marketName(marketToken)` gives the market's on-chain name ("SOL/USD[WSOL-USDC]"). */
export function gmtradeEvent(e: GmTradeEvent, marketName: (token: string) => string | undefined): LiqEvent | null {
  const flags = Number(e.flags);
  const size = big(e.beforeSizeInUsd);
  const tokens = big(e.beforeSizeInTokens);
  const fee = big(e.feesLiquidationFeeAmount);
  const exec = big(e.executionPrice);
  const collPx = big((flags & 2) === 2 ? e.pricesLongMin : e.pricesShortMin);
  const t = Date.parse(e.ts);
  if (size === null || fee === null || !Number.isFinite(flags) || !Number.isFinite(t)) return null;
  const entry = tokens && tokens > 0n ? Number(size) / Number(tokens) : null;
  const name = marketName(e.marketToken);
  return {
    venue: "gmtrade",
    time: Math.floor(t / 1000),
    market: name ? marketLabel(name) : "?",
    side: (flags & 1) === 1 ? "long" : "short",
    sizeUsd: Number(size) / U,
    penaltyUsd: collPx !== null ? (Number(fee) * Number(collPx)) / U : null,
    move: entry && exec !== null ? Number(exec) / entry - 1 : null,
    kind: "full",
    source: "indexer",
    how: "Liquidation fee (GMTrade's name) in the TradeEvent",
    account: e.user,
  };
}

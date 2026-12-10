// Liquidation events: one shape for every venue, shared by the per-wallet history (components/cards/LiqHistoryCard.tsx)
// and the live feed (scripts/liq-feed.ts → liquidations/recent.json). Decoders: ./jupiter.ts, ./kamino.ts,
// ./marginfi.ts, ./jlend.ts (chain), ./gmtrade.ts (GMTrade's indexer), ./hyperliquid.ts (Hyperliquid's Info API).
// Rules and sources: docs/liq-history.md.

export type LiqVenue = "jupiter" | "kamino" | "marginfi" | "jlend" | "gmtrade" | "hyperliquid";
export const LIQ_VENUES: readonly LiqVenue[] = ["jupiter", "kamino", "marginfi", "jlend", "gmtrade", "hyperliquid"];

export const VENUE_NAME: Record<LiqVenue, string> = {
  jupiter: "Jupiter Perps",
  kamino: "Kamino",
  marginfi: "marginfi",
  jlend: "Jupiter Lend",
  gmtrade: "GMTrade",
  hyperliquid: "Hyperliquid",
};

/** Where a row's numbers come from. */
export type LiqSource =
  | "event" //   the program's own event in the transaction (Jupiter Perps, marginfi, Jupiter Lend)
  | "log" //     the program's own log lines in the transaction (Kamino)
  | "indexer" // GMTrade's public indexer (each row is the decoded event of a liquidation transaction)
  | "api"; //    the venue's own API (Hyperliquid fills and ledger)

export const SOURCE_LABEL: Record<LiqSource, string> = {
  event: "Event decoded from chain",
  log: "Program log from chain",
  indexer: "GMTrade indexer",
  api: "Venue API",
};

export interface LiqEvent {
  venue: LiqVenue;
  /** Unix seconds. */
  time: number;
  /** Perps: the market ("SOL", "BTC", "xyz:NVDA"). Lending: "collateral/debt" ("SOL/USDC"). */
  market: string;
  /** Perps only. */
  side?: "long" | "short";
  /** Perps: position size closed, USD. Lending: debt repaid, USD. null = not valued. */
  sizeUsd: number | null;
  /** What the position lost beyond the debt repaid / a normal close (penalty, bonus, premium, liquidation fee). */
  penaltyUsd: number | null;
  /** Perps: execution price vs the entry price, signed fraction (−0.05 = 5% below entry). */
  move?: number | null;
  /** Execution price (perps) when known. */
  price?: number | null;
  /** "full" close, "partial" (lending: one liquidation of part of the debt), "backstop" (Hyperliquid vault takeover). */
  kind: "full" | "partial" | "backstop";
  source: LiqSource;
  /** One short line: how the penalty was read ("liquidation fee in the event", "repaid × bonus 1%"). */
  how: string;
  /** The liquidated account (position, obligation, marginfi account) or wallet. Per-wallet only; never published. */
  account?: string;
  /** Transaction signature / L1 hash. Per-wallet only (explorer link); never published. */
  tx?: string;
}

/** What a per-wallet read covered, per venue. */
export interface LiqCoverage {
  venue: LiqVenue;
  /** Transactions (or fills) listed in the window, and how many were decoded. */
  listed: number;
  checked: number;
  /** The read could not cover the whole window (cap, or the venue keeps less history). */
  partial: boolean;
  error?: string;
  /** Why this venue has no per-wallet history. */
  unavailable?: string;
}

export interface LiqSummary { count: number; penaltyUsd: number; sizeUsd: number; unpriced: number }

export function summarize(events: LiqEvent[], sinceSec = 0): LiqSummary {
  const s: LiqSummary = { count: 0, penaltyUsd: 0, sizeUsd: 0, unpriced: 0 };
  for (const e of events) {
    if (e.time < sinceSec) continue;
    s.count++;
    if (e.penaltyUsd === null) s.unpriced++;
    else s.penaltyUsd += e.penaltyUsd;
    if (e.sizeUsd !== null) s.sizeUsd += e.sizeUsd;
  }
  return s;
}

export const byTimeDesc = (a: LiqEvent, b: LiqEvent) => b.time - a.time || a.venue.localeCompare(b.venue);

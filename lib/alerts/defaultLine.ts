// The default alert line per protocol (alerts v2), in its own module so pages that only need the numbers (the de-risk
// line's target, components/cockpit/DeRiskLine.tsx) do not load the alert engine (./tiers.ts re-exports both).
export type AlertProtocol = "jupiter" | "phoenix" | "gmtrade" | "hyperliquid" | "kamino" | "marginfi" | "jlend";

/**
 * Default watch line per protocol (fraction). Danger = half, Imminent = a quarter. Grounded in (docs/alerts.md):
 * SOL's adverse move within 30 min exceeded 4.6 % in 1 of 1,000 windows over the year to 2026-12-09 (ETH 4.7 %,
 * BTC 3.5 %; Binance 5-min candles, secondary), so Danger at 5 % covers a late check plus time to act. Kamino and
 * marginfi liquidators use a fresher price than the one stored on chain that we read (Kamino: own Lazer post in the
 * liquidation slot; marginfi: own Pyth push, bank prices up to ~4-5 min old between pushes), so their lines are higher.
 * Hyperliquid sends a position to the book as soon as its mark crosses (docs/hyperliquid.md: liquidations every
 * block, the mark we read is the one it liquidates on), like the Solana perps, so it shares their line.
 */
export const DEFAULT_LINE: Record<AlertProtocol, number> = {
  jupiter: 0.1,
  phoenix: 0.1,
  gmtrade: 0.1,
  hyperliquid: 0.1,
  kamino: 0.12,
  marginfi: 0.12,
  jlend: 0.1,
};

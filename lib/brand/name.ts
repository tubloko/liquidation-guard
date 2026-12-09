// Product name, tagline and the chains line (owner 2026-12-09: brand = Krok Labs, not tied to one chain; the chain goes
// on its own secondary line: "Solana · Hyperliquid" since Hyperliquid shipped, 2026-12-09). "Liquidation Guard" stays only as the name of the
// protect / alerts feature. Used by page metadata, the manifest and the link cards; the link cards draw outlined copies
// (lib/brand/paths.ts), so a text change here needs a re-outline there (brand assets _src/outline.swift).
export const BRAND = "Krok Labs";
export const TAGLINE = "Liquidation risk cockpit for perps and lending";
export const CHAINS_LINE = "Solana · Hyperliquid";

// Product name, tagline and the chains line (owner 2026-12-09: brand = Krok Labs, not tied to one chain; the chain goes
// on its own secondary line: "Solana · Hyperliquid" since Hyperliquid shipped, 2026-12-09). "Liquidation Guard" stays only as the name of the
// protect / alerts feature. Used by page metadata, the manifest and the link cards; the link cards draw outlined copies
// (lib/brand/paths.ts), so a text change here needs a re-outline there (brand assets _src/outline.swift).
export const BRAND = "Krok Labs";
export const TAGLINE = "Liquidation risk cockpit for perps and lending";
export const CHAINS_LINE = "Solana · Hyperliquid";
/** Public contact address (an alias in Google Workspace; never the personal address). */
export const CONTACT_EMAIL = "hello@kroklabs.com";
/** The open core (@kroklabs/core, MIT): the only repository the site links to. The app repository is private (release
 *  runbook stage 6). One place, so moving the core to a GitHub organisation is a one-line change. */
export const CORE_REPO_URL = "https://github.com/tubloko/kroklabs-core";
/** A reviewed public doc of the core (packages/core/docs/<file>, mirrored); test/openCore.test.ts checks it exists. */
export const coreDocUrl = (file: string) => `${CORE_REPO_URL}/blob/main/docs/${file}`;

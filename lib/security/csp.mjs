// Content-Security-Policy for every page, used by next.config.mjs (plain .mjs so the config can import it; unit-
// tested in test/csp.test.ts).
//
// - script-src: 'self' + 'unsafe-inline' (Next.js App Router inlines its bootstrap/flight scripts; nonces would make
//   every page dynamic). No third-party script origin at all. 'unsafe-eval' only in `next dev`.
// - connect-src: our API, Jupiter (perps-api.jup.ag), Phoenix (REST + WebSocket), GMTrade's keeper price API (token
//   mints only, never a wallet: lib/gmtrade/prices.ts), Hyperliquid's public Info API (the EVM accounts the user views,
//   lib/hyperliquid/api.ts), GMTrade's public indexer (the wallet's own liquidations, only when the Liquidation history
//   card is on the board: lib/liqHistory/gmtrade.ts), the map snapshot on
//   raw.githubusercontent.com, the public Solana RPC, and `https:` because "your own RPC" may be any https endpoint
//   the user saves (kept only in localStorage, called straight from the browser).
// - Wallets: Wallet Standard extensions inject their own scripts (extension scripts are not governed by the page's
//   CSP); their icons are data: URIs (img-src data:).
// - No framing (frame-ancestors 'none'), no plugins, no <base> hijack, forms only to self.

/**
 * @param {boolean} [dev]
 * @param {(string | undefined)[]} [dataUrls] the map snapshot's base URL(s) (NEXT_PUBLIC_DATA_BASE_URL); each valid
 *   https origin is listed explicitly next to the default raw.githubusercontent.com (e.g. a Blob store at release)
 * @returns {string}
 */
export function cspHeader(dev = false, dataUrls = []) {
  const dataOrigins = [];
  for (const u of dataUrls) {
    try {
      const o = new URL(String(u)).origin;
      if (o.startsWith("https://") && o !== "https://raw.githubusercontent.com" && !dataOrigins.includes(o)) dataOrigins.push(o);
    } catch {}
  }
  /** @type {Record<string, string[]>} */
  const d = {
    "default-src": ["'self'"],
    "script-src": ["'self'", "'unsafe-inline'", ...(dev ? ["'unsafe-eval'"] : [])],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:"],
    "font-src": ["'self'", "data:"],
    "connect-src": [
      "'self'",
      "https://perps-api.jup.ag",
      "https://perp-api.phoenix.trade",
      "wss://perp-api.phoenix.trade",
      "https://keeper-prod-api.gmtrade.xyz",
      "https://api.hyperliquid.xyz",
      "https://gmx-solana-sqd.squids.live",
      "https://raw.githubusercontent.com",
      ...dataOrigins,
      "https://api.mainnet-beta.solana.com",
      "https:",
      ...(dev ? ["ws:"] : []),
    ],
    "worker-src": ["'self'", "blob:"],
    "frame-src": ["'none'"],
    "frame-ancestors": ["'none'"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
  };
  return Object.entries(d)
    .map(([k, v]) => `${k} ${v.join(" ")}`)
    .join("; ");
}

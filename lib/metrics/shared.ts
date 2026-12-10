// Usage counts: the parts shared by the browser beacon (lib/metrics/client.ts) and the server (lib/metrics/metrics.ts).
// No Node imports. Everything a beacon may carry is listed here; the server drops anything else.
//
// Beacon body (POST /api/m, JSON, at most MAX_BODY_BYTES):
//   { e: "pv", r: <RouteBucket> }                             a page view, by route bucket (never the full path)
//   { e: "act", n: <ActionName> }                             an action step: "<venue>.<step>"
//   { e: "wallets", w: [{ a: <address>, v?: [<WalletVenue>] }] }  wallets shown in the cockpit (at most MAX_WALLETS)
// Wallet addresses are turned into a weekly-salted HMAC on the server and added to HyperLogLog counters; the address
// itself is never stored or logged.

export const MAX_BODY_BYTES = 4096;
export const MAX_WALLETS = 20;

/** Route buckets for page views. A path that matches none of them counts as "other". */
export const ROUTE_BUCKETS = ["/", "/w", "/wallets", "/map", "/method", "/privacy", "/developers", "other"] as const;
export type RouteBucket = (typeof ROUTE_BUCKETS)[number];

/** "/w/<address>/…" → "/w", "/map/SOL" → "/map"; the query string and hash are ignored. */
export function routeBucket(path: string): RouteBucket {
  const p = (path.split(/[?#]/, 1)[0] || "/").replace(/\/+$/, "") || "/";
  if (p === "/") return "/";
  const first = `/${p.split("/")[1] ?? ""}`;
  return (ROUTE_BUCKETS as readonly string[]).includes(first) ? (first as RouteBucket) : "other";
}

/** Venues whose action flows are counted, and the steps of each flow. */
export const ACTION_VENUES = ["jupiter", "kamino", "marginfi", "hyperliquid"] as const;
export type ActionVenue = (typeof ACTION_VENUES)[number];
/** preview: the action sheet opened · simulate: build + guard + simulation finished (Hyperliquid: build + guard, it has
 *  no simulation) · sign: signed bytes (Hyperliquid: the signature over the shown action) verified and sent. */
export const ACTION_STEPS = ["preview", "simulate", "sign"] as const;
export type ActionStep = (typeof ACTION_STEPS)[number];
export type ActionName = `${ActionVenue}.${ActionStep}`;
export const ACTION_NAMES: readonly ActionName[] = ACTION_VENUES.flatMap((v) => ACTION_STEPS.map((s) => `${v}.${s}` as ActionName));

/** Venues a viewed wallet has positions on (counted as unique wallets per venue and week). */
export const WALLET_VENUES = ["jupiter", "phoenix", "gmtrade", "hyperliquid", "kamino", "marginfi", "jlend"] as const;
export type WalletVenue = (typeof WALLET_VENUES)[number];

export const BASE58_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** Wallets a beacon may carry: Solana, or a Hyperliquid (EVM) account in lowercase (lib/address.ts). */
export const WALLET_ADDRESS = /^([1-9A-HJ-NP-Za-km-z]{32,44}|0x[0-9a-f]{40})$/;

export type Beacon =
  | { e: "pv"; r: RouteBucket }
  | { e: "act"; n: ActionName }
  | { e: "wallets"; w: { a: string; v?: WalletVenue[] }[] };

const isIn = <T extends string>(list: readonly T[], x: unknown): x is T => typeof x === "string" && (list as readonly string[]).includes(x);

/** The validated beacon, or null. Unknown event names, buckets, actions or venues, and malformed addresses, fail. */
export function parseBeacon(body: unknown): Beacon | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  if (b.e === "pv") return isIn(ROUTE_BUCKETS, b.r) ? { e: "pv", r: b.r } : null;
  if (b.e === "act") return isIn(ACTION_NAMES, b.n) ? { e: "act", n: b.n } : null;
  if (b.e === "wallets") {
    if (!Array.isArray(b.w) || b.w.length === 0 || b.w.length > MAX_WALLETS) return null;
    const out: { a: string; v?: WalletVenue[] }[] = [];
    for (const x of b.w) {
      if (!x || typeof x !== "object") return null;
      const { a, v } = x as Record<string, unknown>;
      if (typeof a !== "string" || !WALLET_ADDRESS.test(a)) return null;
      if (v === undefined) {
        out.push({ a });
        continue;
      }
      if (!Array.isArray(v) || v.length > WALLET_VENUES.length || !v.every((y) => isIn(WALLET_VENUES, y))) return null;
      out.push({ a, v: [...new Set(v as WalletVenue[])] });
    }
    return { e: "wallets", w: out };
  }
  return null;
}

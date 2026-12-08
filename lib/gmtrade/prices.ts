// Token prices from GMTrade's public keeper API (GraphQL, CORS *, no key). The request carries the Store and token
// MINTS only: never a wallet or position address. Prices are the keeper's min / max (Chainlink Data Streams bid / ask
// for most tokens, the API's `expectedProvider`), USD x 1e20 per raw token unit, the unit the program uses.
// Why not on chain: the program's PriceFeed accounts are written only when a keeper executes an action, so most are
// minutes to days old (17 of 4,695 were younger than 10 min on 2026-12-08); see docs/gmtrade.md.
import { GMTRADE_STORE, KEEPER_API } from "./constants";
import type { Prices } from "./math";

const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const INT = /^\d{1,40}$/;

/** With `mints` the listed tokens; without, EVERY token of the Store (76 on 2026-12-08, ~14 KB), which is what the
 *  cockpit asks for so the request does not reveal which markets a watched wallet trades. */
export const pricesQuery = (mints?: string[]) =>
  `{ tokens(store: "${GMTRADE_STORE}"${mints ? `, pubkeys: ${JSON.stringify(mints)}` : ""}) { pubkey price { ts min max isOpen } meta { name decimals } } }`;
interface Row { pubkey?: unknown; price?: { ts?: unknown; min?: unknown; max?: unknown; isOpen?: unknown } | null; meta?: { name?: unknown; decimals?: unknown } | null }

/** Parses the API answer; tokens without a well-formed price are left out (their rows become Unknown). */
export function parsePrices(json: unknown): Prices {
  const rows = (json as { data?: { tokens?: Row[] } })?.data?.tokens;
  if (!Array.isArray(rows)) throw new Error("GMTrade prices: unexpected answer");
  const out: Prices = {};
  for (const r of rows) {
    const p = r?.price, m = r?.meta;
    if (typeof r?.pubkey !== "string" || !B58.test(r.pubkey) || !p || !m) continue;
    if (typeof p.min !== "string" || typeof p.max !== "string" || !INT.test(p.min) || !INT.test(p.max)) continue;
    if (typeof p.ts !== "number" || typeof m.decimals !== "number" || !Number.isInteger(m.decimals) || m.decimals < 0 || m.decimals > 18) continue;
    const min = BigInt(p.min), max = BigInt(p.max);
    if (min <= 0n || max < min) continue;
    out[r.pubkey] = { min, max, ts: p.ts, open: p.isOpen !== false, decimals: m.decimals, name: typeof m.name === "string" ? m.name : "" };
  }
  return out;
}

async function post(query: string, o: { signal?: AbortSignal; fetchImpl?: typeof fetch }): Promise<Prices> {
  const r = await (o.fetchImpl ?? fetch)(KEEPER_API, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query }),
    signal: o.signal,
    cache: "no-store",
  });
  if (!r.ok) throw new Error(`GMTrade prices: HTTP ${r.status}`);
  return parsePrices(await r.json());
}

/**
 * Prices of every Store token in one request (no mint list sent). Mints in `need` that the answer lacks (a token
 * listed after the Store's list was served, say) are asked for by mint, 100 per request; never silently dropped:
 * a mint still without a price makes its rows Unknown.
 */
export async function fetchPrices(need: string[], o: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {}): Promise<Prices> {
  const out = await post(pricesQuery(), o);
  const missing = [...new Set(need)].filter((m) => B58.test(m) && !out[m]);
  for (let i = 0; i < missing.length; i += 100) Object.assign(out, await post(pricesQuery(missing.slice(i, i + 100)), o));
  return out;
}

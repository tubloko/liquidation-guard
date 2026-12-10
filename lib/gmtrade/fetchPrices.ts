// GMTrade token prices over HTTP: one POST to the keeper API (KEEPER_API), the query and parser from ./prices.ts.
// The request carries the Store and token MINTS only, never a wallet or position address.
import { KEEPER_API } from "@kroklabs/core/gmtrade/constants";
import { B58, parsePrices, pricesQuery } from "@kroklabs/core/gmtrade/prices";
import type { Prices } from "@kroklabs/core/gmtrade/math";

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

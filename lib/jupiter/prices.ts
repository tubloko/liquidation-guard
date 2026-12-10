// Mark prices from the keyless Jupiter endpoint (CORS *). One small GET per market.
import { JUPITER_API, MARKET_MINTS, MARKETS, type MarketSymbol } from "@kroklabs/core/jupiter/constants";

export type Marks = Partial<Record<MarketSymbol, number>>;

export async function fetchMark(m: MarketSymbol, signal?: AbortSignal): Promise<number> {
  const r = await fetch(`${JUPITER_API}/v1/market-stats?mint=${MARKET_MINTS[m]}`, { signal, cache: "no-store" });
  if (!r.ok) throw new Error(`market-stats ${m}: HTTP ${r.status}`);
  const j = (await r.json()) as { price?: string };
  const p = Number(j.price);
  if (!Number.isFinite(p) || p <= 0) throw new Error(`market-stats ${m}: bad price`);
  return p;
}

export async function fetchMarks(signal?: AbortSignal): Promise<Marks> {
  const out: Marks = {};
  const res = await Promise.allSettled(MARKETS.map((m) => fetchMark(m, signal)));
  res.forEach((r, i) => {
    if (r.status === "fulfilled") out[MARKETS[i]] = r.value;
  });
  return out;
}

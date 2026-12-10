// lib/phoenix/client.ts (from spike SP3) — keyless, read-only Phoenix perps client for the browser or a Node function.
// Uses only `fetch` against https://perp-api.phoenix.trade (CORS `*`, checked 2026-12-01).
// No SDK, no keys, no signing. The trader state is parsed by ./trader.ts (the open core): liquidation price from the
// API's own margin block, cross-checked in closed form by risk-core/phoenixMath.ts.

import { parseTraderState, type FundingHourlyEvent, type PhoenixAccount, type PhoenixLiquidationEvent } from "@kroklabs/core/phoenix/trader";

export const PHOENIX_API = "https://perp-api.phoenix.trade";
export const PHOENIX_WS = "wss://perp-api.phoenix.trade/v1/ws";

export class PhoenixHttpError extends Error {
  status: number;
  retryAfterS: number | null;
  constructor(status: number, retryAfterS: number | null, url: string) {
    super(`Phoenix API ${status} for ${url}`);
    this.status = status;
    this.retryAfterS = retryAfterS;
  }
}

// The API answers 429 with `retry-after: 2` after a burst of ~20 requests per IP (measured 2026-12-01);
// sequential ~1-2 req/s is fine. Retry 429 up to `retries` (default 3) times honouring retry-after; the multi-wallet
// queue (lib/multi/queue.ts) passes 0 and does the backoff itself, globally.
async function getJson<T>(path: string, init?: RequestInit, base = PHOENIX_API, retries = 3): Promise<T> {
  const url = `${base}${path}`;
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(url, init);
    if (r.ok) return (await r.json()) as T;
    const ra = r.headers.get("retry-after");
    const retryAfterS = ra ? Number(ra) : null;
    if (r.status !== 429 || attempt >= retries) throw new PhoenixHttpError(r.status, retryAfterS, url);
    await new Promise((res) => setTimeout(res, 1000 * (retryAfterS ?? 2) + Math.random() * 500));
  }
}

/** Positive-uPnL discount per market (riskFactors.upnlBps / 1e4). Cache this; it rarely changes. */
export async function fetchUpnlFactors(): Promise<Record<string, number>> {
  const markets = await getJson<{ symbol: string; riskFactors: { upnlBps: number } }[]>(
    "/v1/view/exchange/markets",
  );
  return Object.fromEntries(markets.map((m) => [m.symbol, m.riskFactors.upnlBps / 1e4]));
}

export async function fetchPhoenixAccount(
  authority: string,
  opts: { upnlFactors?: Record<string, number>; signal?: AbortSignal; retries?: number } = {},
): Promise<PhoenixAccount> {
  const raw = await getJson<any>(`/v1/trader/state/${encodeURIComponent(authority)}`, { signal: opts.signal, cache: "no-store" }, PHOENIX_API, opts.retries);
  return parseTraderState(raw, authority, opts.upnlFactors);
}

/** Per-wallet liquidation history (keyless, paginated). No market-wide REST feed exists. */
export async function fetchLiquidationHistory(
  authority: string,
  opts: { limit?: number; cursor?: string } = {},
): Promise<{ data: PhoenixLiquidationEvent[]; nextCursor?: string | null; hasMore?: boolean }> {
  const q = new URLSearchParams();
  if (opts.limit) q.set("limit", String(opts.limit));
  if (opts.cursor) q.set("cursor", opts.cursor);
  return getJson(`/v1/users/${encodeURIComponent(authority)}/liquidation-history?${q}`);
}

/**
 * Live trader state over WS (keyless). Re-fetch REST on each message is the simplest correct use:
 * the WS snapshot/delta does not carry the margin block (README of Rise 0.10.0).
 */
export function subscribeTraderState(
  authority: string,
  onMessage: (msg: unknown) => void,
  traderPdaIndex = 0,
): () => void {
  const ws = new WebSocket(PHOENIX_WS);
  ws.onopen = () =>
    ws.send(JSON.stringify({ type: "subscribe", subscription: { channel: "traderState", authority, traderPdaIndex } }));
  ws.onmessage = (e) => onMessage(JSON.parse(String(e.data)));
  return () => ws.close();
}

/** Hourly funding the wallet actually paid/received (keyless). Newest first. */
export async function fetchFundingHourly(authority: string, signal?: AbortSignal, retries?: number): Promise<FundingHourlyEvent[]> {
  try {
    const j = await getJson<{ events?: FundingHourlyEvent[] }>(`/v1/users/${encodeURIComponent(authority)}/funding-hourly`, { signal, cache: "no-store" }, PHOENIX_API, retries);
    return j.events ?? [];
  } catch (e) {
    if (e instanceof PhoenixHttpError && e.status === 404) return []; // "User not found": no Phoenix history
    throw e;
  }
}

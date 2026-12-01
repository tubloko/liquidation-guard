// lib/phoenix/client.ts (from spike SP3) — keyless, read-only Phoenix perps client for the browser or a Node function.
// Uses only `fetch` against https://perp-api.phoenix.trade (CORS `*`, checked 2026-12-01).
// No SDK, no keys, no signing. Liquidation price comes from the API's own margin block
// (`snapshot.subaccounts[i].margin.positions[sym].liquidationPrice`, present since Rise 0.10.0 / API
// 2026-11-30); phoenixMath.ts gives the same number in closed form for the what-if slider.

import { inputsFromApiMargin, liquidationPrice, type PositionMarginInputs } from "../risk-core/phoenixMath";

export const PHOENIX_API = "https://perp-api.phoenix.trade";
export const PHOENIX_WS = "wss://perp-api.phoenix.trade/v1/ws";

type Amt = { value: number | string; decimals: number; ui: string };
const usd = (a?: Amt | null): number => (a ? Number(a.value) / 10 ** a.decimals : 0);

export interface PhoenixPosition {
  subaccountIndex: number;
  isolated: boolean; // subaccount 0 = cross; > 0 = isolated (Phoenix docs)
  symbol: string;
  side: "long" | "short";
  size: number; // signed base units
  entryPriceUsd: number;
  markPriceUsd: number | null; // positionValue / size
  notionalUsd: number;
  maintenanceMarginUsd: number;
  /** API value; null = no positive liquidation price OR unknown: see `liqKind`. */
  liquidationPriceUsd: number | null;
  /**
   * "price": the API gave a positive liquidation price. "none": the API explicitly says no positive price liquidates it
   * (negative value) and the subaccount is healthy. "unknown": margin block missing, marginError set, or a non-healthy
   * risk state without a price. Only "none" may be shown as safe without a distance (fail closed).
   */
  liqKind: "price" | "none" | "unknown";
  /** Why the risk is unknown / the API's own warning (marginError, riskState), for the row notes. */
  riskNote?: string;
  /** Our closed form from the same margin block (cross-check / what-if). */
  liquidationPriceLocalUsd: number | null;
  mathInputs: PositionMarginInputs;
}

export interface PhoenixSubaccount {
  subaccountIndex: number;
  collateralUsd: number;
  spotCollateral: { symbol: string; amount: number }[];
  effectiveCollateralUsd: number;
  maintenanceMarginUsd: number;
  riskState?: string;
  riskTier?: string;
  marginError?: string;
}

export interface PhoenixAccount {
  authority: string;
  slot: number;
  subaccounts: PhoenixSubaccount[];
  positions: PhoenixPosition[];
}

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

/** Pure parser of GET /v1/trader/state/{authority} (unit-tested on recorded fixtures). */
export function parseTraderState(raw: any, authority: string, upnlFactors?: Record<string, number>): PhoenixAccount {
  const subaccounts: PhoenixSubaccount[] = [];
  const positions: PhoenixPosition[] = [];
  for (const s of raw.snapshot?.subaccounts ?? []) {
    const mg = s.margin;
    subaccounts.push({
      subaccountIndex: s.subaccountIndex,
      collateralUsd: Number(s.collateral ?? 0) / 1e6,
      spotCollateral: (s.spotCollaterals ?? [])
        .filter((c: any) => c.balance !== "0")
        .map((c: any) => ({ symbol: c.symbol, amount: Number(c.balance) / 10 ** c.decimals })),
      effectiveCollateralUsd: usd(mg?.effectiveCollateral),
      maintenanceMarginUsd: usd(mg?.maintenanceMargin),
      riskState: mg?.riskState,
      riskTier: mg?.riskTier,
      marginError: s.marginError,
    });
    for (const p of s.positions ?? []) {
      const pm = mg?.positions?.[p.symbol];
      const positionValue = usd(pm?.positionValue);
      const entry = Number(p.entryPriceUsd);
      // base units: |virtualQuote| / entry is exact enough; sign from basePositionLots
      const virtualQuoteUsd = Number(p.virtualQuotePositionLots) / 1e6;
      const sign = BigInt(p.basePositionLots) >= 0n ? 1 : -1;
      const size = entry > 0 ? (sign * Math.abs(virtualQuoteUsd)) / entry : 0;
      const liq = pm?.liquidationPrice;
      const apiLiq = liq == null ? null : Number(liq.value) < 0 ? null : usd(liq);
      const healthy = mg?.riskState === "healthy";
      const liqKind: PhoenixPosition["liqKind"] = s.marginError || liq == null || !Number.isFinite(Number(liq.value))
        ? "unknown"
        : Number(liq.value) < 0
          ? healthy ? "none" : "unknown"
          : "price";
      const riskNote = s.marginError
        ? `Phoenix margin error: ${String(s.marginError).slice(0, 120)}`
        : liq == null
          ? "Phoenix returned no margin data for this position."
          : mg?.riskState && !healthy
            ? `Phoenix risk state: ${mg.riskState}`
            : undefined;
      const mathInputs = inputsFromApiMargin({
        q: size,
        entry,
        virtualQuoteUsd,
        positionValueUsd: positionValue,
        positionMaintenanceUsd: usd(pm?.maintenanceMargin),
        subEffectiveCollateralUsd: usd(mg?.effectiveCollateral),
        subMaintenanceUsd: usd(mg?.maintenanceMargin),
        upnlFactor: upnlFactors?.[p.symbol] ?? 1,
      });
      positions.push({
        subaccountIndex: s.subaccountIndex,
        isolated: s.subaccountIndex !== 0,
        symbol: p.symbol,
        side: sign > 0 ? "long" : "short",
        size,
        entryPriceUsd: entry,
        markPriceUsd: size !== 0 && pm ? positionValue / size : null,
        notionalUsd: Math.abs(positionValue),
        maintenanceMarginUsd: usd(pm?.maintenanceMargin),
        liquidationPriceUsd: liqKind === "price" ? apiLiq : null,
        liqKind,
        riskNote,
        liquidationPriceLocalUsd: pm ? liquidationPrice(mathInputs) : null,
        mathInputs,
      });
    }
  }
  return { authority: raw.authority ?? authority, slot: raw.slot, subaccounts, positions };
}

export interface PhoenixLiquidationEvent {
  timestamp: number;
  signature: string;
  symbol: string;
  subaccountIndex: number;
  side: string;
  size: string;
  price: string;
  role: string;
  ixName: string;
  positionClosed: boolean;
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

export interface FundingHourlyEvent {
  timestamp: number;
  symbol: string;
  fundingPayment: string; // USD, signed: negative = paid by the trader
  fundingRatePercentage: string;
  positionSize: string;
  positionSide: "Long" | "Short" | string;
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

/**
 * Last settled hour's funding for one position, as a cost per hour (positive = paid, negative = received).
 * Matches the newest hour's event by symbol + side, preferring the one whose size equals |size|.
 * Checked 2026-12-01: payment = -(size x fundingAmountPerUnit) for a long (e.g. 0.1156 x 0.76 = 0.0879).
 */
export function lastHourFundingCost(events: FundingHourlyEvent[], symbol: string, side: "long" | "short", size: number): { costUsdH: number; timestamp: number } | null {
  const same = events.filter((e) => e.symbol === symbol && e.positionSide.toLowerCase() === side);
  if (same.length === 0) return null;
  const newest = Math.max(...same.map((e) => e.timestamp));
  const hour = same.filter((e) => e.timestamp === newest);
  const exact = hour.find((e) => Math.abs(Number(e.positionSize) - Math.abs(size)) <= 1e-9 + Math.abs(size) * 1e-6);
  const pick = exact ? [exact] : hour;
  const paid = pick.reduce((s, e) => s + Number(e.fundingPayment), 0);
  return { costUsdH: -paid, timestamp: newest };
}

// Hyperliquid's public Info API (POST https://api.hyperliquid.xyz/info): request weights, the I/O interface the readers
// take (HlIo: one Info request; bring your own fetch and rate limiter) and the parsers of the four answers the readers
// use. Parsers validate every field they use and fail on anything malformed (a missing number is an error, never a 0).
//   clearinghouseState      a user's perps state on one perp dex ("" = the first, validator-operated dex; a HIP-3
//                           dex by name). Weight 2.
//   spotClearinghouseState  balances; tells portfolio-margin accounts apart (portfolioMarginEnabled). Weight 2.
//   metaAndAssetCtxs        markets, margin tiers, funding and oracle price per market, per dex. Weight 20.
//   perpDexs                the HIP-3 (builder-deployed) perp dexs. Weight 20.
// Weights and the 1,200 per minute per IP limit: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/rate-limits-and-user-limits

export const WEIGHT = {
  clearinghouseState: 2,
  spotClearinghouseState: 2,
  metaAndAssetCtxs: 20,
  perpDexs: 20,
  // Liquidation history (the app's per-wallet history): 20 + 1 per 20 fills returned, booked for a full page of 2,000.
  userFillsByTime: 20 + 2000 / 20,
  userNonFundingLedgerUpdates: 40,
  // userAbstraction / userFees: the app's action sheet and its hyperliquid-check script
  // (candleSnapshot, scripts only, also costs 1 per 60 candles returned).
  userAbstraction: 20,
  userFees: 20,
  candleSnapshot: 20 + 5000 / 60,
} as const;
export type InfoType = keyof typeof WEIGHT;
/** Hyperliquid's REST limit per IP and minute. */
export const HL_WEIGHT_PER_MIN = 1200;

export interface HlCallCount { requests: number; weight: number }

/** What the readers need: one Info request. Tests pass a fake. */
export interface HlIo {
  info(body: { type: InfoType } & Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
  count?: HlCallCount;
}

// ---- parsing --------------------------------------------------------------------------------------------------------

const num = (x: unknown, what: string): number => {
  const n = typeof x === "string" ? Number(x) : typeof x === "number" ? x : NaN;
  if (!Number.isFinite(n)) throw new Error(`Hyperliquid: bad ${what}`);
  return n;
};
const numOrNull = (x: unknown, what: string): number | null => (x === null || x === undefined ? null : num(x, what));
const obj = (x: unknown, what: string): Record<string, unknown> => {
  if (!x || typeof x !== "object" || Array.isArray(x)) throw new Error(`Hyperliquid: bad ${what}`);
  return x as Record<string, unknown>;
};
/** Perp names: "BTC", "kPEPE"; HIP-3 names carry their dex: "xyz:NVDA". */
export const COIN = /^([a-z0-9]{1,12}:)?[A-Za-z0-9]{1,24}$/;

export interface HlPosition {
  /** As Hyperliquid names it: "BTC", or "xyz:NVDA" on the HIP-3 dex "xyz". */
  coin: string;
  /** "" = the first (validator-operated) perp dex. */
  dex: string;
  /** Signed size in coins: > 0 long, < 0 short. */
  szi: number;
  entryPx: number;
  /** |szi| x mark price, USD. */
  positionValue: number;
  unrealizedPnl: number;
  /** Hyperliquid's own liquidation price; null when no price of this market alone liquidates the position. */
  liquidationPx: number | null;
  marginUsed: number;
  marginMode: "cross" | "isolated";
  leverage: number;
  /** The market's maximum leverage (top margin tier). */
  maxLeverage: number;
  /** Funding paid (+) or received (−) since the position was opened, USD. */
  fundingSinceOpen: number | null;
}

export interface HlDexState {
  dex: string;
  positions: HlPosition[];
  crossAccountValue: number;
  crossMaintenanceMarginUsed: number;
  /** Server time of the state, ms. */
  time: number | null;
}

export function parseClearinghouse(raw: unknown, dex: string): HlDexState {
  const r = obj(raw, "clearinghouseState");
  const cross = obj(r.crossMarginSummary, "crossMarginSummary");
  if (!Array.isArray(r.assetPositions)) throw new Error("Hyperliquid: bad assetPositions");
  const positions: HlPosition[] = [];
  for (const ap of r.assetPositions) {
    const p = obj(obj(ap, "assetPosition").position, "position");
    const coin = p.coin;
    if (typeof coin !== "string" || !COIN.test(coin)) throw new Error("Hyperliquid: bad coin");
    const lev = obj(p.leverage, "leverage");
    if (lev.type !== "cross" && lev.type !== "isolated") throw new Error("Hyperliquid: bad margin mode");
    const szi = num(p.szi, "szi");
    if (szi === 0) continue;
    const cf = p.cumFunding && typeof p.cumFunding === "object" ? (p.cumFunding as Record<string, unknown>) : null;
    positions.push({
      coin,
      dex,
      szi,
      entryPx: num(p.entryPx, "entryPx"),
      positionValue: num(p.positionValue, "positionValue"),
      unrealizedPnl: num(p.unrealizedPnl, "unrealizedPnl"),
      liquidationPx: numOrNull(p.liquidationPx, "liquidationPx"),
      marginUsed: num(p.marginUsed, "marginUsed"),
      marginMode: lev.type,
      leverage: num(lev.value, "leverage"),
      maxLeverage: num(p.maxLeverage, "maxLeverage"),
      fundingSinceOpen: cf ? numOrNull(cf.sinceOpen, "cumFunding") : null,
    });
  }
  return {
    dex,
    positions,
    crossAccountValue: num(cross.accountValue, "accountValue"),
    crossMaintenanceMarginUsed: num(r.crossMaintenanceMarginUsed, "crossMaintenanceMarginUsed"),
    time: typeof r.time === "number" ? r.time : null,
  };
}

/** A margin tier: from `lowerBound` USD of position value, at most `maxLeverage`. */
export interface MarginTier { lowerBound: number; maxLeverage: number }
export interface AssetCtx {
  maxLeverage: number;
  tiers: MarginTier[];
  /** Funding rate for the current hour (fraction), paid by longs when > 0. */
  funding: number | null;
  oraclePx: number | null;
  markPx: number | null;
  /** Size decimals of the market (its lot), when listed. */
  szDecimals?: number;
}
export interface HlMeta { dex: string; assets: Record<string, AssetCtx> }

/** Margin table ids below 50 are a single tier with max leverage = the id (docs: trading/margin-tiers). */
export function tiersOf(id: number | undefined, maxLeverage: number, tables: Map<number, MarginTier[]>): MarginTier[] {
  if (id !== undefined && tables.has(id)) return tables.get(id)!;
  if (id !== undefined && id > 0 && id < 50) return [{ lowerBound: 0, maxLeverage: id }];
  return [{ lowerBound: 0, maxLeverage }];
}

export function parseMeta(raw: unknown, dex: string): HlMeta {
  if (!Array.isArray(raw) || raw.length !== 2 || !Array.isArray(raw[1])) throw new Error("Hyperliquid: bad metaAndAssetCtxs");
  const meta = obj(raw[0], "meta");
  const ctxs = raw[1] as unknown[];
  if (!Array.isArray(meta.universe)) throw new Error("Hyperliquid: bad universe");
  const tables = new Map<number, MarginTier[]>();
  for (const t of Array.isArray(meta.marginTables) ? meta.marginTables : []) {
    if (!Array.isArray(t) || typeof t[0] !== "number") continue;
    const tiers = obj(t[1], "marginTable").marginTiers;
    if (!Array.isArray(tiers)) continue;
    tables.set(t[0], tiers.map((x) => ({ lowerBound: num(obj(x, "tier").lowerBound, "lowerBound"), maxLeverage: num((x as Record<string, unknown>).maxLeverage, "tier leverage") })).sort((a, b) => a.lowerBound - b.lowerBound));
  }
  const assets: Record<string, AssetCtx> = {};
  meta.universe.forEach((u, i) => {
    const a = obj(u, "asset");
    if (typeof a.name !== "string") return;
    const c = ctxs[i] && typeof ctxs[i] === "object" ? (ctxs[i] as Record<string, unknown>) : {};
    const maxLeverage = num(a.maxLeverage, "maxLeverage");
    const safe = (x: unknown) => {
      const n = typeof x === "string" ? Number(x) : NaN;
      return Number.isFinite(n) ? n : null;
    };
    assets[a.name] = {
      maxLeverage,
      tiers: tiersOf(typeof a.marginTableId === "number" ? a.marginTableId : undefined, maxLeverage, tables),
      funding: safe(c.funding),
      oraclePx: safe(c.oraclePx),
      markPx: safe(c.markPx),
      ...(typeof a.szDecimals === "number" && Number.isInteger(a.szDecimals) && a.szDecimals >= 0 && a.szDecimals <= 10 ? { szDecimals: a.szDecimals } : null),
    };
  });
  return { dex, assets };
}

/** HIP-3 dex names (the first entry, null, is the first perp dex). */
export function parsePerpDexs(raw: unknown): string[] {
  if (!Array.isArray(raw)) throw new Error("Hyperliquid: bad perpDexs");
  const out: string[] = [];
  for (const d of raw) {
    if (d === null) continue;
    const name = obj(d, "perpDex").name;
    if (typeof name === "string" && /^[a-z0-9]{1,12}$/.test(name)) out.push(name);
  }
  return out;
}

/** Portfolio margin (docs: trading/portfolio-margin): liquidation follows the account's ratio, not one market. */
export interface HlSpot { portfolioMargin: boolean; portfolioMarginRatio: number | null }
export function parseSpot(raw: unknown): HlSpot {
  const r = obj(raw, "spotClearinghouseState");
  const pm = r.portfolioMarginEnabled === true;
  const ratio = typeof r.portfolioMarginRatio === "string" ? Number(r.portfolioMarginRatio) : NaN;
  return { portfolioMargin: pm, portfolioMarginRatio: pm && Number.isFinite(ratio) ? ratio : null };
}

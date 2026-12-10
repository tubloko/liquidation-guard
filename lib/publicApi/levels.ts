// Public levels API v0 (GET /api/v0/levels/perps/<market>, GET /api/v0/levels/lending/sol; docs: app/developers,
// docs/public-api.md). Pure: turns the published snapshots (packages/core/src/map/schema.ts, lib/data/lendingSchema.ts) into a
// stable JSON shape. Aggregates only, the same rule as the published map: price buckets, sums and counts; no wallet,
// position, obligation or account address ever appears (the snapshots hold none, and nothing here adds one).
//
// Jupiter licence note: the perps buckets are computed from on-chain position accounts, not Jupiter API content. The
// snapshot's reference price (`mark`) comes from Jupiter's market-stats API, so it is NOT re-served: the response
// gives the bucket grid only. The lending reference price is the protocols' own on-chain oracle / reserve price.
import type { MarketMap, Overflow, SideTotal } from "@kroklabs/core/map/schema";
import { LENDING_PROTOCOLS, oldestPartAt, PROTOCOL_LABEL, type LendingMap, type LendingProtocol, type UsdCount } from "@/lib/data/lendingSchema";
import { lendingFreshness, mapFreshness, type Freshness } from "@/lib/data/freshness";

export const API_VERSION = "v0";
export const PERPS_MARKETS = ["sol", "btc", "eth"] as const;
export const LENDING_MARKETS = ["sol"] as const;
export const DOCS_PATH = "/developers";
export const TERMS = "Free, best effort, no uptime promise. Attribution required: \"Data: Krok Labs\". Commercial access, higher limits or per-wallet data: hello@kroklabs.com.";

// Cache: the perps map is collected every ~10 min, the lending levels every ~3 h.
export const PERPS_CACHE = "public, max-age=60, s-maxage=300, stale-while-revalidate=600";
export const LENDING_CACHE = "public, max-age=300, s-maxage=1800, stale-while-revalidate=3600";
export const NO_STORE = "no-store";
export const CORS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, OPTIONS",
  "access-control-allow-headers": "content-type",
  "access-control-max-age": "86400",
};
/** Per network and server instance: 30 requests at once, then 1 every 2 s (30 a minute). Cached answers do not count. */
export const RATE_BURST = 30;
export const RATE_PER_S = 0.5;

/** Bucket edges as clean decimals (start + i*step in floating point gives 36.800000000000004). */
const edge = (x: number) => Number(x.toFixed(8));
const usd = (x: number) => Math.round(x);

export interface Side { usd: number; positions: number }
export interface PerpsLevels {
  version: typeof API_VERSION;
  dataset: "perps-liquidation-levels";
  market: string;
  asOf: string;
  ageSeconds: number;
  freshness: Freshness;
  slot: number;
  unit: "USD";
  grid: { start: number; step: number; buckets: number };
  /** Non-empty buckets only, lowest price first. long = longs liquidated if the price falls to this bucket; short = shorts liquidated if it rises to it. */
  buckets: { from: number; to: number; long: Side; short: Side }[];
  /** Positions whose liquidation price is outside the grid. */
  outsideGrid: { below: { long: Side; short: Side }; above: { long: Side; short: Side } };
  totals: { long: Side & { collateralUsd: number }; short: Side & { collateralUsd: number } };
  scannedAccounts: number;
  source: { venue: string; data: string; method: string };
  attribution: string;
  terms: string;
  docs: string;
}

const side = (u: number, n: number): Side => ({ usd: usd(u), positions: n });
const total = (t: SideTotal) => ({ usd: usd(t.usd), positions: t.n, collateralUsd: usd(t.collateralUsd) });
const outside = (o: Overflow) => ({ long: side(o.longUsd, o.longN), short: side(o.shortUsd, o.shortN) });

export function perpsLevels(m: MarketMap, nowMs: number): PerpsLevels {
  const f = mapFreshness(m.generatedAt, nowMs);
  return {
    version: API_VERSION,
    dataset: "perps-liquidation-levels",
    market: m.market,
    asOf: m.generatedAt,
    ageSeconds: Math.round((f.ageMs ?? 0) / 1000),
    freshness: f.level,
    slot: m.slot,
    unit: "USD",
    grid: { start: edge(m.start), step: edge(m.step), buckets: m.nBuckets },
    buckets: m.buckets.map(([i, lu, ln, su, sn]) => ({ from: edge(m.start + i * m.step), to: edge(m.start + (i + 1) * m.step), long: side(lu, ln), short: side(su, sn) })),
    outsideGrid: { below: outside(m.overflow.below), above: outside(m.overflow.above) },
    totals: { long: total(m.totals.long), short: total(m.totals.short) },
    scannedAccounts: m.scannedAccounts,
    source: {
      venue: "Jupiter Perpetuals",
      data: "Every open position account of the Jupiter Perps program on Solana, read from chain",
      method: "Exact liquidation price per position (size / max leverage + close fee + borrow fee to now), summed into price buckets; position size in USD",
    },
    attribution: "Data: Krok Labs · Jupiter Perps positions read from Solana · Powered by Jupiter",
    terms: TERMS,
    docs: DOCS_PATH,
  };
}

export interface Debt { debtUsd: number; borrowers: number }
export interface LendingLevels {
  version: typeof API_VERSION;
  dataset: "lending-liquidation-levels";
  market: string;
  asOf: string;
  ageSeconds: number;
  freshness: Freshness;
  unit: "USD";
  /** SOL price (USD) the grid was built around: the protocols' on-chain price at snapshot time. */
  referencePrice: number;
  /** Smallest debt (USD) a borrower needs to be counted. */
  minDebtUsd: number;
  grid: { start: number; step: number; buckets: number };
  /** Non-empty buckets only. solFalls = debt liquidated if SOL falls to this bucket; solRises = if SOL rises to it. Size = the borrower's whole debt. */
  buckets: { from: number; to: number; solFalls: Debt; solRises: Debt }[];
  outsideGrid: { below: { solFalls: Debt; solRises: Debt }; above: { solFalls: Debt; solRises: Debt } };
  totals: { solFalls: Debt & { collateralUsd: number }; solRises: Debt & { collateralUsd: number } };
  protocols: Partial<Record<LendingProtocol, {
    name: string;
    asOf: string;
    referencePrice: number;
    scannedAccounts: number;
    totals: { solFalls: Debt & { collateralUsd: number }; solRises: Debt & { collateralUsd: number } };
    /** Already past the threshold at snapshot prices: not in the buckets. */
    liquidatableNow: Debt;
    /** Debt no SOL move alone liquidates (hedged loops, non-SOL collateral): not in the buckets. */
    noSolTrigger: Debt;
    /** A leg in a token that only partly follows SOL (JLP): not in the buckets. */
    partlySol: Debt | null;
    /** The latest read of this protocol failed; this part is from an earlier read. */
    stale: boolean;
  }>>;
  source: { venues: string[]; data: string; method: string };
  attribution: string;
  terms: string;
  docs: string;
}

const debt = (u: number, n: number): Debt => ({ debtUsd: usd(u), borrowers: n });
const debtOf = (x: UsdCount): Debt => debt(x.usd, x.n);
const debtTotal = (t: SideTotal) => ({ debtUsd: usd(t.usd), borrowers: t.n, collateralUsd: usd(t.collateralUsd) });
const debtOutside = (o: Overflow) => ({ solFalls: debt(o.longUsd, o.longN), solRises: debt(o.shortUsd, o.shortN) });

export function lendingLevels(m: LendingMap, nowMs: number): LendingLevels {
  const asOf = oldestPartAt(m);
  const f = lendingFreshness(asOf, nowMs);
  const protocols: LendingLevels["protocols"] = {};
  for (const p of LENDING_PROTOCOLS) {
    const part = m.protocols[p];
    if (!part) continue;
    protocols[p] = {
      name: PROTOCOL_LABEL[p],
      asOf: part.generatedAt,
      referencePrice: part.refPrice,
      scannedAccounts: part.scanned,
      totals: { solFalls: debtTotal(part.totals.long), solRises: debtTotal(part.totals.short) },
      liquidatableNow: debtOf(part.liquidatableNow),
      noSolTrigger: debtOf(part.noSolTrigger),
      partlySol: part.partlySol ? debtOf(part.partlySol) : null,
      stale: !!part.error,
    };
  }
  return {
    version: API_VERSION,
    dataset: "lending-liquidation-levels",
    market: m.market,
    asOf,
    ageSeconds: Math.round((f.ageMs ?? 0) / 1000),
    freshness: f.level,
    unit: "USD",
    referencePrice: m.mark,
    minDebtUsd: m.minDebtUsd,
    grid: { start: edge(m.start), step: edge(m.step), buckets: m.nBuckets },
    buckets: m.buckets.map(([i, lu, ln, su, sn]) => ({ from: edge(m.start + i * m.step), to: edge(m.start + (i + 1) * m.step), solFalls: debt(lu, ln), solRises: debt(su, sn) })),
    outsideGrid: { below: debtOutside(m.overflow.below), above: debtOutside(m.overflow.above) },
    totals: { solFalls: debtTotal(m.totals.long), solRises: debtTotal(m.totals.short) },
    protocols,
    source: {
      venues: LENDING_PROTOCOLS.filter((p) => m.protocols[p]).map((p) => PROTOCOL_LABEL[p]),
      data: "Every borrower account of these protocols on Solana, read from chain, valued at the protocols' own on-chain prices",
      method: "SOL price at which each borrower reaches the protocol's liquidation threshold, all else equal; the borrower's whole debt summed into price buckets",
    },
    attribution: "Data: Krok Labs · Kamino, marginfi and Jupiter Lend accounts read from Solana · Powered by Jupiter",
    terms: TERMS,
    docs: DOCS_PATH,
  };
}

export const apiHeaders = (cache: string): Record<string, string> => ({ ...CORS, "cache-control": cache, "x-robots-tag": "noindex" });
export const apiError = (status: number, error: string, extra: Record<string, string> = {}) =>
  Response.json({ version: API_VERSION, error, docs: DOCS_PATH }, { status, headers: { ...apiHeaders(NO_STORE), ...extra } });

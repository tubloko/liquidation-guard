// Market liquidation map snapshot format (written by scripts/snapshot.ts, read by the app).
// Aggregated price buckets only: no owner or position addresses are ever written.
export const MAP_SCHEMA = 1;

/** [bucketIndex, longUsd, longCount, shortUsd, shortCount]; bucket price range = start + i*step .. +step. */
export type Bucket = [number, number, number, number, number];
export interface SideTotal { usd: number; n: number; collateralUsd: number }

export interface MarketMap {
  schema: typeof MAP_SCHEMA;
  market: string;
  generatedAt: string; // ISO
  slot: number;
  mark: number; // mark at snapshot time
  start: number;
  step: number;
  buckets: Bucket[];
  /** Positions whose liquidation price falls outside [start, start + nBuckets*step]. */
  overflow: { below: { longUsd: number; longN: number; shortUsd: number; shortN: number }; above: { longUsd: number; longN: number; shortUsd: number; shortN: number } };
  totals: { long: SideTotal; short: SideTotal };
  nBuckets: number;
  scannedAccounts: number;
}

export interface CustodySampleJson { cum: string; t: number }
export interface MapIndex {
  schema: typeof MAP_SCHEMA;
  generatedAt: string;
  slot: number;
  markets: Record<string, { file: string; mark: number; long: SideTotal; short: SideTotal }>;
  /** cumulativeInterestRate samples per custody, for the app's measured carry window. */
  custodySamples: Record<string, CustodySampleJson>;
}

export function isMarketMap(x: any): x is MarketMap {
  return !!(
    x && x.schema === MAP_SCHEMA && typeof x.market === "string" && Array.isArray(x.buckets) &&
    typeof x.step === "number" && x.step > 0 && typeof x.start === "number" && typeof x.mark === "number" && x.totals?.long && x.totals?.short
  );
}
export function isMapIndex(x: any): x is MapIndex {
  return !!x && x.schema === MAP_SCHEMA && typeof x.markets === "object" && typeof x.custodySamples === "object";
}

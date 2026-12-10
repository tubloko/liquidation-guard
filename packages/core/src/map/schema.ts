// Market liquidation map snapshot format (written by the app's collector, read by the app; the data itself is public).
// Aggregated price buckets only: no owner or position addresses are ever written.
export const MAP_SCHEMA = 1;

/** [bucketIndex, longUsd, longCount, shortUsd, shortCount]; bucket price range = start + i*step .. +step. */
export type Bucket = [number, number, number, number, number];
export interface SideTotal { usd: number; n: number; collateralUsd: number }

export interface Overflow { longUsd: number; longN: number; shortUsd: number; shortN: number }

/** The bucket grid shared by the perps map and the lending map (the app's lending map schema); queries and charts take it. */
export interface BucketMap {
  market: string;
  generatedAt: string; // ISO
  mark: number; // reference price at snapshot time (the grid is built around it)
  start: number;
  step: number;
  buckets: Bucket[];
  /** Entries whose liquidation price falls outside [start, start + nBuckets*step]. */
  overflow: { below: Overflow; above: Overflow };
  totals: { long: SideTotal; short: SideTotal };
  nBuckets: number;
}

export interface MarketMap extends BucketMap {
  schema: typeof MAP_SCHEMA;
  slot: number;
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

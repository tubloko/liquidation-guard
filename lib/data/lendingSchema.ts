// Lending liquidation levels snapshot (written by scripts/lending-snapshot.ts, read by /map/SOL).
// Same bucket grid and tuple as the perps map (packages/core/src/map/schema.ts), with the two sides renamed:
//   "long"  side = borrower debt liquidated if SOL FALLS to the bucket price (SOL / LST collateral against other debt)
//   "short" side = borrower debt liquidated if SOL RISES to the bucket price (SOL / LST debt against other collateral)
// Bar size = the borrower's whole debt in USD at snapshot prices. Aggregated buckets only: no wallet, obligation,
// account or position address is ever written.
//
// Readers (the page, the link card, the collector reading its previous file) go through parseLendingMap: every part,
// its totals and every bucket are checked as finite numbers; a part that fails is dropped and the combined buckets
// and totals are rebuilt from the parts that remain, so one bad part never takes the perps map down with it.
import type { Bucket, BucketMap, Overflow, SideTotal } from "@kroklabs/core/map/schema";

export const LENDING_SCHEMA = 1;
import { LENDING_PROTOCOLS, type LendingProtocol } from "@kroklabs/core/lending/protocols";
export { LENDING_PROTOCOLS, type LendingProtocol };
export const PROTOCOL_LABEL: Record<LendingProtocol, string> = { kamino: "Kamino (main market)", marginfi: "marginfi", jlend: "Jupiter Lend" };

export interface UsdCount { usd: number; n: number }

/** Why a protocol's read failed this run (its previous part is kept): a fixed set, never free text. */
export const LENDING_ERRORS = ["timeout", "refused", "http_429", "other"] as const;
export type LendingError = (typeof LENDING_ERRORS)[number];

export interface LendingPart {
  /** When this protocol's part was read. A failed read keeps the previous part, so it can be older than the file. */
  generatedAt: string;
  slot: number;
  /** SOL price (USD) this protocol valued its positions at (its own reserve / oracle price). */
  refPrice: number;
  /** Accounts read from chain (obligations / margin accounts / positions). */
  scanned: number;
  /** Borrowers with SOL price exposure and at least minDebtUsd of debt, drawn in the buckets or the overflow. */
  totals: { long: SideTotal; short: SideTotal };
  /** This part's own buckets on `grid` (the file's grid unless the part was kept from an earlier run and re-gridded). */
  grid: { start: number; step: number; nBuckets: number };
  buckets: Bucket[];
  overflow: { below: Overflow; above: Overflow };
  /** Already past the liquidation threshold at snapshot prices (waiting for a liquidator, or bad debt): not drawn. */
  liquidatableNow: UsdCount;
  /** Debt that no SOL price alone liquidates (hedged loops such as LST/SOL, or debt covered by non-SOL collateral). */
  noSolTrigger: UsdCount;
  /** Borrowers with a leg in a token whose price only partly follows SOL (JLP): not drawn. Absent in older files. */
  partlySol?: UsdCount;
  /** Borrowers we could not price (oracle setup not supported) or resolve (liquidated tick): not drawn. */
  unresolved: number;
  /** Number of RPC calls this part took. */
  rpcCalls: number;
  /** Set when this run's read failed and this (older) part was kept. */
  error?: LendingError;
}

export interface LendingMap extends BucketMap {
  schema: typeof LENDING_SCHEMA;
  kind: "lending";
  /** Smallest debt (USD) a borrower needs to be counted. */
  minDebtUsd: number;
  protocols: Record<LendingProtocol, LendingPart | null>;
}

/** Shallow shape check (top level only). Readers use parseLendingMap. */
export function isLendingMap(x: any): x is LendingMap {
  return !!(
    x && x.schema === LENDING_SCHEMA && x.kind === "lending" && typeof x.market === "string" && Array.isArray(x.buckets) &&
    typeof x.step === "number" && x.step > 0 && typeof x.start === "number" && typeof x.mark === "number" &&
    x.totals?.long && x.totals?.short && x.protocols && typeof x.protocols === "object"
  );
}

/** Generation time of the oldest protocol part actually present (what the UI shows as the lending snapshot age). */
export function oldestPartAt(m: LendingMap): string {
  const ts = LENDING_PROTOCOLS.map((p) => m.protocols[p]?.generatedAt).filter((t): t is string => !!t);
  return ts.length ? ts.reduce((a, b) => (a < b ? a : b)) : m.generatedAt;
}

// ---- deep validation -------------------------------------------------------------------------------------------------
const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const nonNeg = (v: unknown): v is number => fin(v) && v >= 0;
const count = (v: unknown): v is number => nonNeg(v) && Number.isInteger(v);
const isTime = (v: unknown): v is string => typeof v === "string" && v.length <= 40 && Number.isFinite(Date.parse(v));

function usdCount(x: any): UsdCount | null {
  return x && nonNeg(x.usd) && count(x.n) ? { usd: x.usd, n: x.n } : null;
}
function sideTotal(x: any): SideTotal | null {
  return x && nonNeg(x.usd) && count(x.n) && nonNeg(x.collateralUsd) ? { usd: x.usd, n: x.n, collateralUsd: x.collateralUsd } : null;
}
function overflow(x: any): Overflow | null {
  return x && nonNeg(x.longUsd) && count(x.longN) && nonNeg(x.shortUsd) && count(x.shortN)
    ? { longUsd: x.longUsd, longN: x.longN, shortUsd: x.shortUsd, shortN: x.shortN }
    : null;
}
/** A bucket is exactly 5 finite numbers: an integer index on the grid, then USD / count / USD / count, none negative. */
export function isValidBucket(b: unknown, nBuckets: number): b is Bucket {
  return (
    Array.isArray(b) && b.length === 5 && count(b[0]) && b[0] < nBuckets &&
    nonNeg(b[1]) && count(b[2]) && nonNeg(b[3]) && count(b[4])
  );
}
export const errorCode = (e: unknown): LendingError | undefined =>
  e === undefined || e === null ? undefined : (LENDING_ERRORS as readonly unknown[]).includes(e) ? (e as LendingError) : "other";

/**
 * One protocol part, deep-checked against the file's grid; null when anything is missing, non-finite, negative or off
 * the grid. Unknown fields are not copied; a legacy free-text `error` becomes "other".
 */
export function parseLendingPart(x: any, grid: { start: number; step: number; nBuckets: number }): LendingPart | null {
  if (!x || typeof x !== "object") return null;
  const g = x.grid;
  if (!g || g.start !== grid.start || g.step !== grid.step || g.nBuckets !== grid.nBuckets) return null;
  if (!isTime(x.generatedAt) || !nonNeg(x.slot) || !(fin(x.refPrice) && x.refPrice > 0) || !count(x.scanned)) return null;
  if (!count(x.unresolved) || !count(x.rpcCalls)) return null;
  const long = sideTotal(x.totals?.long);
  const short = sideTotal(x.totals?.short);
  const below = overflow(x.overflow?.below);
  const above = overflow(x.overflow?.above);
  const now = usdCount(x.liquidatableNow);
  const none = usdCount(x.noSolTrigger);
  const partly = x.partlySol === undefined ? undefined : usdCount(x.partlySol);
  if (!long || !short || !below || !above || !now || !none || partly === null) return null;
  if (!Array.isArray(x.buckets) || !x.buckets.every((b: unknown) => isValidBucket(b, grid.nBuckets))) return null;
  const part: LendingPart = {
    generatedAt: x.generatedAt,
    slot: x.slot,
    refPrice: x.refPrice,
    scanned: x.scanned,
    totals: { long, short },
    grid: { start: grid.start, step: grid.step, nBuckets: grid.nBuckets },
    buckets: x.buckets.map((b: Bucket) => [b[0], b[1], b[2], b[3], b[4]] as Bucket),
    overflow: { below, above },
    liquidatableNow: now,
    noSolTrigger: none,
    unresolved: x.unresolved,
    rpcCalls: x.rpcCalls,
  };
  if (partly) part.partlySol = partly;
  const err = errorCode(x.error);
  if (err) part.error = err;
  return part;
}

/**
 * The lending file, deep-checked. Top-level fields must be sound; each part is checked on its own and dropped when it
 * fails; the combined buckets, overflow and totals are rebuilt from the parts that remain (plain sums, as the
 * collector's combine() wrote them). null when nothing usable is left.
 */
export function parseLendingMap(x: any): LendingMap | null {
  if (!x || typeof x !== "object" || x.schema !== LENDING_SCHEMA || x.kind !== "lending") return null;
  if (typeof x.market !== "string" || x.market.length > 16 || !isTime(x.generatedAt)) return null;
  if (!(fin(x.mark) && x.mark > 0) || !(fin(x.step) && x.step > 0) || !fin(x.start) || !(count(x.nBuckets) && x.nBuckets > 0 && x.nBuckets <= 100_000)) return null;
  if (!nonNeg(x.minDebtUsd) || !x.protocols || typeof x.protocols !== "object") return null;
  const grid = { start: x.start, step: x.step, nBuckets: x.nBuckets };
  const protocols: Record<LendingProtocol, LendingPart | null> = { kamino: null, marginfi: null, jlend: null };
  const acc = new Map<number, Bucket>();
  const zero = (): Overflow => ({ longUsd: 0, longN: 0, shortUsd: 0, shortN: 0 });
  const ov = { below: zero(), above: zero() };
  const totals = { long: { usd: 0, n: 0, collateralUsd: 0 }, short: { usd: 0, n: 0, collateralUsd: 0 } };
  let kept = 0;
  for (const p of LENDING_PROTOCOLS) {
    const part = parseLendingPart(x.protocols[p], grid);
    if (!part) continue;
    kept++;
    protocols[p] = part;
    for (const [i, lu, ln, su, sn] of part.buckets) {
      const b = acc.get(i) ?? ([i, 0, 0, 0, 0] as Bucket);
      b[1] += lu; b[2] += ln; b[3] += su; b[4] += sn;
      acc.set(i, b);
    }
    for (const k of ["below", "above"] as const) {
      ov[k].longUsd += part.overflow[k].longUsd; ov[k].longN += part.overflow[k].longN;
      ov[k].shortUsd += part.overflow[k].shortUsd; ov[k].shortN += part.overflow[k].shortN;
    }
    for (const s of ["long", "short"] as const) {
      totals[s].usd += part.totals[s].usd; totals[s].n += part.totals[s].n; totals[s].collateralUsd += part.totals[s].collateralUsd;
    }
  }
  if (!kept) return null;
  return {
    schema: LENDING_SCHEMA,
    kind: "lending",
    market: x.market,
    generatedAt: x.generatedAt,
    mark: x.mark,
    start: grid.start,
    step: grid.step,
    nBuckets: grid.nBuckets,
    buckets: [...acc.values()].sort((a, b) => a[0] - b[0]),
    overflow: ov,
    totals,
    minDebtUsd: x.minDebtUsd,
    protocols,
  };
}

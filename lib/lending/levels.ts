// From per-borrower exposures to the published lending snapshot: tally, bucket (same grid as the perps map), combine
// the protocols. Pure; unit-tested. Nothing that identifies a borrower leaves this module: only sums and counts.
import { aggregate, type LiqPoint } from "../data/aggregate";
import {
  LENDING_PROTOCOLS, LENDING_SCHEMA, parseLendingMap, parseLendingPart, type LendingError, type LendingMap, type LendingPart, type LendingProtocol, type UsdCount,
} from "../data/lendingSchema";
import type { Bucket, Overflow } from "@kroklabs/core/map/schema";
import { solLiquidation, type Exposure } from "@kroklabs/core/lending/exposure";

export const DEFAULT_MIN_DEBT_USD = 1;

export interface Tally {
  points: LiqPoint[];
  now: UsdCount;
  none: UsdCount;
  /** Borrowers with a leg in a token that only partly follows SOL (JLP): counted, not drawn. */
  partlySol: UsdCount;
  unresolved: number;
  scanned: number;
}
export const newTally = (): Tally => ({ points: [], now: { usd: 0, n: 0 }, none: { usd: 0, n: 0 }, partlySol: { usd: 0, n: 0 }, unresolved: 0, scanned: 0 });

export type Outcome = "skip" | "down" | "up" | "now" | "none" | "partly-sol";

/** Adds one borrower. Returns what happened to it (for diagnostics and tests). */
export function addExposure(t: Tally, e: Exposure, solPrice: number, minDebtUsd = DEFAULT_MIN_DEBT_USD): Outcome {
  if (!(e.debtUsd >= minDebtUsd)) return "skip";
  if (e.partlySolLeg) {
    // JLP and the like: neither held at its price nor moved with SOL (packages/core/src/lending/groups.ts PARTLY_SOL).
    t.partlySol.usd += e.debtUsd;
    t.partlySol.n += 1;
    return "partly-sol";
  }
  if (e.collSol === 0 && e.debtSol === 0) return "skip"; // no SOL price exposure at all: not part of the SOL map
  const r = solLiquidation(e, solPrice);
  if (r.kind === "down" || r.kind === "up") {
    t.points.push({ side: r.kind === "down" ? "long" : "short", liq: r.liq, sizeUsd: e.debtUsd, collateralUsd: e.collateralUsd });
    return r.kind;
  }
  const c = r.kind === "now" ? t.now : t.none;
  c.usd += e.debtUsd;
  c.n += 1;
  return r.kind;
}

export interface PartMeta { generatedAt: string; slot: number; refPrice: number; rpcCalls: number }

/** Buckets one protocol's tally on the grid built around `mark` (the same grid for every protocol of a run). */
export function partFromTally(t: Tally, meta: PartMeta, mark: number): LendingPart {
  const m = aggregate("SOL", t.points, mark, { generatedAt: meta.generatedAt, slot: meta.slot, scannedAccounts: t.scanned });
  const r = (x: number) => Math.round(x);
  return {
    generatedAt: meta.generatedAt,
    slot: meta.slot,
    refPrice: meta.refPrice,
    scanned: t.scanned,
    totals: m.totals,
    grid: { start: m.start, step: m.step, nBuckets: m.nBuckets },
    buckets: m.buckets,
    overflow: m.overflow,
    liquidatableNow: { usd: r(t.now.usd), n: t.now.n },
    noSolTrigger: { usd: r(t.none.usd), n: t.none.n },
    partlySol: { usd: r(t.partlySol.usd), n: t.partlySol.n },
    unresolved: t.unresolved,
    rpcCalls: meta.rpcCalls,
  };
}

export interface Grid { start: number; step: number; nBuckets: number }

const emptyOverflow = (): Overflow => ({ longUsd: 0, longN: 0, shortUsd: 0, shortN: 0 });

/**
 * Moves a part's buckets onto another grid by bucket midpoint (used when a protocol's previous part is kept after a
 * failed read and the new grid differs). Entries that fall outside the new grid go to its overflow.
 */
export function regrid(buckets: Bucket[], from: Grid, to: Grid): { buckets: Bucket[]; overflow: { below: Overflow; above: Overflow } } {
  const acc = new Map<number, Bucket>();
  const overflow = { below: emptyOverflow(), above: emptyOverflow() };
  for (const [i, lu, ln, su, sn] of buckets) {
    const mid = from.start + (i + 0.5) * from.step;
    const j = Math.floor((mid - to.start) / to.step);
    if (j < 0 || j >= to.nBuckets) {
      const o = j < 0 ? overflow.below : overflow.above;
      o.longUsd += lu; o.longN += ln; o.shortUsd += su; o.shortN += sn;
      continue;
    }
    const b = acc.get(j) ?? ([j, 0, 0, 0, 0] as Bucket);
    b[1] += lu; b[2] += ln; b[3] += su; b[4] += sn;
    acc.set(j, b);
  }
  return { buckets: [...acc.values()].sort((a, b) => a[0] - b[0]), overflow };
}

/**
 * One lending map from the protocol parts. Fresh parts are already on `grid`; a part kept from an earlier run (its
 * protocol failed this time) is re-gridded. Combined buckets and totals are plain sums.
 */
export function combine(
  parts: Partial<Record<LendingProtocol, LendingPart | null>>,
  grid: Grid,
  meta: { generatedAt: string; mark: number; minDebtUsd: number },
): LendingMap {
  const acc = new Map<number, Bucket>();
  const overflow = { below: emptyOverflow(), above: emptyOverflow() };
  const totals = { long: { usd: 0, n: 0, collateralUsd: 0 }, short: { usd: 0, n: 0, collateralUsd: 0 } };
  const out: Record<LendingProtocol, LendingPart | null> = { kamino: null, marginfi: null, jlend: null };
  const addOv = (to: { below: Overflow; above: Overflow }, from: { below: Overflow; above: Overflow }) => {
    for (const k of ["below", "above"] as const) {
      to[k].longUsd += from[k].longUsd; to[k].longN += from[k].longN;
      to[k].shortUsd += from[k].shortUsd; to[k].shortN += from[k].shortN;
    }
  };
  for (const p of LENDING_PROTOCOLS) {
    const part = parts[p];
    if (!part) continue;
    const g = part.grid;
    let buckets = part.buckets;
    let ov = part.overflow;
    if (!(g.start === grid.start && g.step === grid.step && g.nBuckets === grid.nBuckets)) {
      const moved = regrid(part.buckets, g, grid);
      addOv(moved.overflow, part.overflow);
      buckets = moved.buckets;
      ov = moved.overflow;
    }
    for (const [i, lu, ln, su, sn] of buckets) {
      const b = acc.get(i) ?? ([i, 0, 0, 0, 0] as Bucket);
      b[1] += lu; b[2] += ln; b[3] += su; b[4] += sn;
      acc.set(i, b);
    }
    addOv(overflow, ov);
    for (const s of ["long", "short"] as const) {
      totals[s].usd += part.totals[s].usd;
      totals[s].n += part.totals[s].n;
      totals[s].collateralUsd += part.totals[s].collateralUsd;
    }
    out[p] = { ...part, grid: { ...grid }, buckets, overflow: ov };
  }
  return {
    schema: LENDING_SCHEMA,
    kind: "lending",
    market: "SOL",
    generatedAt: meta.generatedAt,
    mark: meta.mark,
    start: grid.start,
    step: grid.step,
    nBuckets: grid.nBuckets,
    buckets: [...acc.values()].sort((a, b) => a[0] - b[0]),
    overflow,
    totals,
    minDebtUsd: meta.minDebtUsd,
    protocols: out,
  };
}

/**
 * The published reason a protocol's read failed (never the raw message, which can carry endpoint details):
 * "timeout" (our time limit or the endpoint's), "http_429" (rate limited), "refused" (the endpoint answered with an
 * RPC error, 403 or 5xx), else "other" (decode errors, missing or stale prices, network errors).
 */
export function classifyLendingError(e: unknown): LendingError {
  const x = e as { name?: unknown; message?: unknown; status?: unknown; code?: unknown } | null;
  const msg = typeof x?.message === "string" ? x.message : String(e ?? "");
  if (x?.name === "TimeoutError" || /time(d)?[ -]?out/i.test(msg)) return "timeout";
  if (x?.status === 429 || /\bHTTP 429\b|too many requests/i.test(msg)) return "http_429";
  const status = typeof x?.status === "number" ? x.status : undefined;
  if (typeof x?.code === "number" || status === 403 || (status !== undefined && status >= 500) || /\bHTTP (403|5\d\d)\b/.test(msg)) return "refused";
  return "other";
}

/**
 * The parts a collector run publishes. A fresh part is used when it passes the readers' own deep check
 * (parseLendingPart); otherwise, or when the protocol failed, the previous file's part is kept if it is younger than
 * `keepMs` AND passes the deep check (the previous file is parsed with parseLendingMap, which drops bad parts), marked
 * with this run's error code. Anything else: null (the protocol is shown as unavailable).
 */
export function chooseParts(
  fresh: Partial<Record<LendingProtocol, LendingPart>>,
  previousFile: unknown,
  errors: Partial<Record<LendingProtocol, LendingError>>,
  nowMs: number,
  keepMs: number,
): { parts: Record<LendingProtocol, LendingPart | null>; rejectedFresh: LendingProtocol[] } {
  const prev = parseLendingMap(previousFile);
  const parts: Record<LendingProtocol, LendingPart | null> = { kamino: null, marginfi: null, jlend: null };
  const rejectedFresh: LendingProtocol[] = [];
  for (const p of LENDING_PROTOCOLS) {
    const f = fresh[p];
    if (f) {
      if (parseLendingPart(f, f.grid)) {
        parts[p] = f;
        continue;
      }
      rejectedFresh.push(p);
    }
    const old = prev?.protocols[p];
    const err = errors[p] ?? (f ? "other" : undefined);
    if (old && nowMs - Date.parse(old.generatedAt) < keepMs) parts[p] = { ...old, error: err ?? old.error };
  }
  return { parts, rejectedFresh };
}

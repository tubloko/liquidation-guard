// Per-wallet GMTrade positions, read from chain (I/O injected):
//   discover(owner)   1 x getProgramAccounts  GMTrade program, dataSize = Position (680), discriminator @0,
//                     owner @56, a 16-byte slice of size_in_usd -> the wallet's OPEN position accounts (accounts with
//                     size 0 are kept by the program after a close and are skipped). The browser repeats it every 5 min.
//   readWallets()     ONE getMultipleAccounts (per 100 keys) of every wallet's open positions + their Market accounts
//                     (PDA ["market", store, market_token], derived; known from the previous read, so a second call
//                     happens only when a position is in a market not seen before), then ONE keeper-API request for
//                     the prices of the index / long / short / collateral tokens of those markets (mints only).
// Fail closed: a wallet that cannot be listed is an error, never "no positions"; a position without a fresh price is
// Unknown; until parity with GMTrade's own numbers is established every row is "unverified" and never Safe.
import { PublicKey } from "@solana/web3.js";
import { DISC, GMTRADE_PROGRAM, GMTRADE_STORE, MAX_PRICE_AGE_S, POSITION_DISC_B58, POSITION_OWNER_AT, POSITION_SIZE, POSITION_SIZE_SLICE } from "./constants.ts";
import { decodeMarket, decodePosition, type GmMarket, type GmPosition, type Side } from "./layout.ts";
import { borrowRatePerSecond, fundingRate, holdingPerHour, valuate, type Prices, type Valuation } from "./math.ts";
import { distance } from "../risk-core/unify.ts";
import { riskState, type BurnMethod, type RiskState } from "../risk-core/types.ts";
import { gmtradeLiqCost, type LiqCost } from "../risk-core/liqCost.ts";

export type Filter = { dataSize: number } | { memcmp: { offset: number; bytes: string } };
export interface GmtradeIo {
  gpa(program: string, filters: Filter[], slice: { offset: number; length: number }): Promise<{ pubkey: string; data: Uint8Array }[]>;
  /** Any number of keys (the implementation splits by 100); null for a missing account. */
  gma(keys: string[]): Promise<(Uint8Array | null)[]>;
  prices(mints: string[]): Promise<Prices>;
  /** Unix seconds (tests pin it). */
  nowSec?: () => number;
}

/** The exact discovery filters (the /api/rpc allow-list accepts only this shape, src/rpc/lendingScans.ts). */
export const discoveryFilters = (owner: string): Filter[] => [
  { dataSize: POSITION_SIZE },
  { memcmp: { offset: 0, bytes: POSITION_DISC_B58 } },
  { memcmp: { offset: POSITION_OWNER_AT, bytes: owner } },
];

export interface GmDiscovery {
  /** ms of the listing (0 = never listed). */
  at: number;
  /** Open position accounts. */
  positions: string[];
  /** Why the last listing failed (the previous list, if any, is kept). */
  error?: string;
  /** The failure was the RPC's (or /api/rpc's scan budget's) rate limit: retried at the next refresh. */
  rateLimited?: boolean;
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 160);
const isZero = (b: Uint8Array) => b.every((x) => x === 0);

export async function discover(owner: string, io: GmtradeIo, prev?: GmDiscovery, nowMs = Date.now()): Promise<GmDiscovery> {
  try {
    const r = await io.gpa(GMTRADE_PROGRAM, discoveryFilters(owner), POSITION_SIZE_SLICE);
    return { at: nowMs, positions: r.filter((a) => a.data.length === POSITION_SIZE_SLICE.length && !isZero(a.data)).map((a) => a.pubkey).sort() };
  } catch (e) {
    return { at: prev?.at ?? 0, positions: prev?.positions ?? [], error: msg(e), ...(/429|rate limit/i.test(msg(e)) ? { rateLimited: true } : null) };
  }
}

export const marketPda = (marketToken: string): string =>
  PublicKey.findProgramAddressSync([new TextEncoder().encode("market"), new PublicKey(GMTRADE_STORE).toBytes(), new PublicKey(marketToken).toBytes()], new PublicKey(GMTRADE_PROGRAM))[0].toBase58();

// ---- model --------------------------------------------------------------------------------------------------------
export const UNVERIFIED_NOTE = "GMTrade: computed from public docs and on-chain data; not yet checked against GMTrade's own numbers, so it is never shown as Safe.";

export interface GmtradePosition {
  /** "gmt:<position account>". */
  id: string;
  pubkey: string;
  /** "SOL/USD" (the market name before its pool). */
  market: string;
  /** "SOL/USD[WSOL-USDC]". */
  marketName: string;
  marketAddress: string;
  side: Side;
  sizeUsd: number;
  collateralUsd: number;
  collateralSymbol: string;
  entry: number;
  mark: number | null;
  /** Price PnL minus pending borrow, funding and close fees (what closing now would realise, before impact). */
  pnlUsd: number | null;
  liquidationPrice: number | null;
  distance: number | null;
  state: RiskState;
  /** state was lowered from Safe to Unknown only because GMTrade parity is not established yet. */
  riskUnverified: boolean;
  burnPerHourUsd: number | null;
  burnMethod: BurnMethod;
  notes: string[];
  /** Age (s) of the oldest price used, null without prices. */
  priceAgeS: number | null;
  /** Exact-input valuation (what-if model), null without prices. */
  valuation: Valuation | null;
  /** What a liquidation would cost (src/risk-core/liqCost.ts). */
  liqCost?: LiqCost | null;
}

export interface GmtradeWallet {
  positions: GmtradePosition[];
  /** ms of the position listing these rows come from. */
  listedAt: number;
  /** Listing failed and nothing was listed before: positions unknown (an error for the card, never "none"). */
  failed?: string;
  /** Never listed yet because of a rate limit: still loading (listed at a later refresh), never "none". */
  pending?: boolean;
  /** Listing failed but an earlier list was used (new positions may be missing). */
  outdated?: number;
}

/** Measured borrowing factor growth per market: the two latest distinct market clocks seen in this session. */
export interface RateSample { clock: number; long: bigint; short: bigint }
export interface ReadCache {
  /** position -> market account (from earlier reads). */
  marketOf: Map<string, string>;
  samples: Map<string, { prev?: RateSample; cur: RateSample }>;
}
export const newReadCache = (): ReadCache => ({ marketOf: new Map(), samples: new Map() });

/** A borrow rate measured between two market updates at least this far apart (s) is preferred over the model. */
export const MIN_MEASURE_S = 60;

function measuredRate(cache: ReadCache, m: GmMarket, side: Side): number | null {
  const s = cache.samples.get(m.pubkey);
  if (!s?.prev) return null;
  const dt = s.cur.clock - s.prev.clock;
  if (dt < MIN_MEASURE_S) return null;
  const d = side === "long" ? s.cur.long - s.prev.long : s.cur.short - s.prev.short;
  return d >= 0n ? Number(d) / 1e20 / dt : null;
}

function sample(cache: ReadCache, m: GmMarket) {
  const cur: RateSample = { clock: m.clocks.borrowing, long: m.pools.borrowingFactor.long, short: m.pools.borrowingFactor.short };
  const s = cache.samples.get(m.pubkey);
  if (!s) cache.samples.set(m.pubkey, { cur });
  else if (cur.clock > s.cur.clock) cache.samples.set(m.pubkey, { prev: s.cur, cur });
}

export function positionRow(pos: GmPosition, m: GmMarket, px: Prices, nowSec: number, measured: number | null): GmtradePosition {
  const idx = px[m.indexToken], col = px[pos.collateralToken];
  const base = {
    id: `gmt:${pos.pubkey}`,
    pubkey: pos.pubkey,
    market: m.name.split("[")[0] || m.name,
    marketName: m.name,
    marketAddress: m.pubkey,
    side: pos.side,
    sizeUsd: Number(pos.sizeInUsd) / 1e20,
    collateralSymbol: col?.name || "collateral",
    liqCost: gmtradeLiqCost({ sizeUsd: Number(pos.sizeInUsd) / 1e20, liquidationFeeFactor: Number(m.cfg.liquidationFeeFactor) / 1e20 }),
  };
  const notes: string[] = [];
  if (!idx || !col) {
    return { ...base, collateralUsd: NaN, entry: idx ? Number(pos.sizeInUsd) / 1e20 / (Number(pos.sizeInTokens) / 10 ** idx.decimals) : NaN, mark: null, pnlUsd: null, liquidationPrice: null, distance: null, state: "unknown", riskUnverified: false, burnPerHourUsd: null, burnMethod: "none", notes: ["No GMTrade price for this market: risk unknown.", UNVERIFIED_NOTE], priceAgeS: null, valuation: null };
  }
  const model = borrowRatePerSecond(m, pos.side, px);
  const rate = measured ?? model;
  const fr = fundingRate(m, nowSec);
  const v = valuate(pos, m, idx, col, nowSec, rate, fr);
  const hold = holdingPerHour(pos, m, rate, fr);
  const age = Math.max(0, nowSec - Math.min(idx.ts, col.ts));
  const d = distance(pos.side, v.mark, v.liqPrice);
  // Liquidatable at the keeper's current prices = Liquidated, even when the mid-price distance is a hair above 0.
  let state: RiskState = v.bufferUsd < 0 ? "liquidated" : v.liqPrice === null ? "safe" : riskState(d);
  let riskUnverified = false;
  if (age > MAX_PRICE_AGE_S) {
    notes.push(`GMTrade price ${Math.round(age / 60)} min old: risk unknown until a fresh price arrives.`);
    state = "unknown";
  } else if (state === "safe") {
    state = "unknown";
    riskUnverified = true;
  }
  if (!idx.open) notes.push("Market closed (off-hours): the closed-market liquidation factor applies.");
  if (m.cfg.maxPositionImpactFactorForLiquidations > 0n) notes.push("This market caps price impact for liquidations above 0: impact is not modelled here.");
  if (v.linked) notes.push(`${col.name} collateral moves with the price in the liquidation price.`);
  else if (col.name && !/^USD/.test(col.name)) notes.push(`${col.name} collateral held at its current price.`);
  notes.push(measured !== null ? "Borrow rate measured between two market updates." : "Borrow rate ≈ the market's curve at current usage.");
  notes.push(UNVERIFIED_NOTE);
  return {
    ...base,
    collateralUsd: v.collateralUsd,
    entry: v.entry,
    mark: v.mark,
    pnlUsd: v.pnlUsd - v.fees.total,
    liquidationPrice: v.liqPrice,
    distance: d,
    state,
    riskUnverified,
    burnPerHourUsd: hold.total,
    burnMethod: hold.total === null ? "none" : measured !== null ? "measured" : "instant",
    notes,
    priceAgeS: age,
    valuation: v,
  };
}

/**
 * Reads every listed wallet: one getMultipleAccounts of positions + markets (a second one only for a market not seen
 * before), one price request. Throws when the account read or the prices fail (the loader keeps the last good data).
 */
export async function readWallets(entries: { owner: string; discovery: GmDiscovery }[], io: GmtradeIo, cache: ReadCache = newReadCache()): Promise<{ wallets: Record<string, GmtradeWallet> }> {
  const nowSec = io.nowSec ? io.nowSec() : Math.floor(Date.now() / 1000);
  const posKeys = [...new Set(entries.flatMap((e) => e.discovery.positions))];
  const hinted = [...new Set(posKeys.map((k) => cache.marketOf.get(k)).filter((x): x is string => !!x))];
  const raw = new Map<string, Uint8Array | null>();
  const read = async (keys: string[]) => {
    const todo = keys.filter((k) => !raw.has(k));
    if (!todo.length) return;
    const res = await io.gma(todo);
    todo.forEach((k, i) => raw.set(k, res[i] ?? null));
  };
  await read([...posKeys, ...hinted]);
  const positions = new Map<string, GmPosition>();
  for (const k of posKeys) {
    const b = raw.get(k);
    if (!b) continue; // closed since the listing
    const p = decodePosition(k, b);
    if (p.sizeInUsd === 0n || p.store !== GMTRADE_STORE) continue;
    positions.set(k, p);
    cache.marketOf.set(k, marketPda(p.marketToken));
  }
  await read([...new Set([...positions.keys()].map((k) => cache.marketOf.get(k)!))]);
  const markets = new Map<string, GmMarket>();
  for (const k of new Set([...positions.keys()].map((p) => cache.marketOf.get(p)!))) {
    const b = raw.get(k);
    if (b) {
      const m = decodeMarket(k, b);
      markets.set(k, m);
      sample(cache, m);
    }
  }
  const mints = new Set<string>();
  for (const m of markets.values()) [m.indexToken, m.longToken, m.shortToken].forEach((x) => mints.add(x));
  for (const p of positions.values()) mints.add(p.collateralToken);
  const px = mints.size ? await io.prices([...mints]) : {};
  const wallets: Record<string, GmtradeWallet> = {};
  for (const e of entries) {
    const rows: GmtradePosition[] = [];
    for (const k of e.discovery.positions) {
      const p = positions.get(k);
      if (!p || p.owner !== e.owner) continue;
      const m = markets.get(cache.marketOf.get(k)!);
      if (!m || m.marketToken !== p.marketToken) continue;
      rows.push(positionRow(p, m, px, nowSec, measuredRate(cache, m, p.side)));
    }
    const never = e.discovery.at === 0;
    wallets[e.owner] = {
      positions: rows,
      listedAt: e.discovery.at,
      ...(e.discovery.error && never ? (e.discovery.rateLimited ? { pending: true } : { failed: e.discovery.error }) : null),
      ...(e.discovery.error && !never ? { outdated: e.discovery.at } : null),
    };
  }
  return { wallets };
}

export { DISC };

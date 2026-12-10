// Kamino Lend (klend) main market: reserve / market / obligation layouts and the obligation health rule.
// Re-expressed from internal decoders whose offsets were checked against Kamino-Finance/klend master and mainnet
// bytes on 2026-11-26. klend is BUSL-1.1; only layout facts and the arithmetic are used (no code copied).
//
// Health (refresh_obligation): unhealthy = sum(deposit value x liquidation threshold), debt = sum(borrow value x
// borrow factor); in an elevation group the group's liquidation threshold applies and the borrow factor is 1.
// Liquidatable when debt >= unhealthy. Prices: each reserve's own last refreshed market price (Reserve.liquidity
// .market_price_sf), so no oracle account is read.
import { Le } from "./bytes.ts";
import { emptyExposure, type Exposure } from "./exposure.ts";
import { isPartlySol, isSolGroup } from "./groups.ts";
import { parseScopeEntry } from "./marginfi.ts";

export const KLEND_PROGRAM = "KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD";
export const KAMINO_MAIN_MARKET = "7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF";
export const RESERVE_SIZE = 8624;
export const OBLIGATION_SIZE = 3344;
/** Obligation bytes 96..2286: 8 deposit slots, 5 borrow slots, elevation group. Owner and market are outside it. */
export const OBLIGATION_SLICE = { offset: 96, length: 2190 } as const;
/** Obligation.has_debt (u8 @2287) == 1, as a memcmp filter (base58 of [1]). */
export const HAS_DEBT_FILTER = { memcmp: { offset: 2287, bytes: "2" } } as const;

export interface KReserve {
  address: string;
  market: string;
  mint: string;
  decimals: number;
  /** USD per whole token at the reserve's last refresh. */
  price: number;
  priceTs: number;
  /** Liquidity units (base units, fractional): total supplied = available + borrowed - fees. */
  available: number;
  borrowed: number;
  fees: number;
  cumBorrowRate: number;
  ctokenSupply: number;
  ltv: number;
  liqThreshold: number;
  borrowFactor: number;
  status: number;
  name: string;
  /** ReserveConfig liquidation settings (src/risk-core/liqCost.ts): min / max liquidation bonus (bps), the bad-debt
   *  bonus (bps) and the share of the bonus the protocol keeps (%). Offsets: ReserveConfig @4856, klend v1.28.0
   *  reserve.rs; checked on mainnet bytes 2026-12-09 (SOL 100 / 1000 / 99 bps, 50%; ETH min 500). */
  liqBonus?: { minBps: number; maxBps: number; badDebtBps: number; protocolFeePct: number };
}

export function parseReserve(address: string, bytes: Uint8Array): KReserve {
  const r = new Le(bytes);
  if (r.length < RESERVE_SIZE) throw new Error("klend reserve: short account");
  const nameBytes = bytes.subarray(5032, 5064);
  const z = nameBytes.indexOf(0);
  return {
    address,
    market: r.pubkey(32),
    mint: r.pubkey(128),
    decimals: r.u64(272),
    price: r.sf(248),
    priceTs: r.u64(264),
    available: r.u64(224),
    borrowed: r.sf(232),
    fees: r.sf(344) + r.sf(360) + r.sf(376),
    cumBorrowRate: r.bsf(296),
    ctokenSupply: r.u64(2592),
    ltv: r.u8(4872) / 100,
    liqThreshold: r.u8(4873) / 100,
    borrowFactor: r.u64(5008) / 100,
    status: r.u8(4856),
    name: new TextDecoder().decode(z >= 0 ? nameBytes.subarray(0, z) : nameBytes),
    liqBonus: { minBps: r.u16(4874), maxBps: r.u16(4876), badDebtBps: r.u16(4878), protocolFeePct: r.u8(4871) },
  };
}

/**
 * LendingMarket liquidation settings (klend v1.28.0 lending_market.rs; offsets checked on the main market 2026-12-09:
 * 10%, 95%, $2, $2,500,000): close factor @126 (u8 %), insolvency LTV @127 (u8 %), min full-liquidation value @128
 * (u64 USD), max liquidatable value at once @136 (u64 USD). The program logs "liquidation_close_factor_pct: 10,
 * liquidation_max_value: 2500000" in every liquidation read (test/fixtures/liq-cost).
 */
export function parseMarketLiq(bytes: Uint8Array): { closeFactor: number; insolvencyLtv: number; minFullUsd: number; maxAtOnceUsd: number } | null {
  if (bytes.length < 144) return null;
  const r = new Le(bytes);
  return { closeFactor: r.u8(126) / 100, insolvencyLtv: r.u8(127) / 100, minFullUsd: r.u64(128), maxAtOnceUsd: r.u64(136) };
}

/** LendingMarket.elevation_groups (32 x 72 B @200): id -> liquidation threshold (and the group's max liquidation
 *  bonus, u16 bps at the start of each group). */
export function parseElevationGroups(bytes: Uint8Array): Map<number, { lt: number; ltv: number; maxBonusBps: number }> {
  const out = new Map<number, { lt: number; ltv: number; maxBonusBps: number }>();
  for (let k = 0; k < 32; k++) {
    const o = 200 + 72 * k;
    if (o + 72 > bytes.length) break;
    const id = bytes[o + 2];
    if (id) out.set(id, { ltv: bytes[o + 3] / 100, lt: bytes[o + 4] / 100, maxBonusBps: bytes[o] | (bytes[o + 1] << 8) });
  }
  return out;
}

export interface KObligation {
  deposits: { reserve: string; ctokens: number }[];
  borrows: { reserve: string; borrowedSf: number; cumRate: number }[];
  elevationGroup: number;
}

/** Parses either a full obligation account or the OBLIGATION_SLICE (bytes 96..2286). */
export function parseObligation(bytes: Uint8Array): KObligation {
  const r = new Le(bytes);
  const base = bytes.length === OBLIGATION_SLICE.length ? OBLIGATION_SLICE.offset : 0;
  if (base === 0 && bytes.length < 2288) throw new Error("klend obligation: short account");
  const at = (o: number) => o - base;
  const deposits: KObligation["deposits"] = [];
  for (let k = 0; k < 8; k++) {
    const o = at(96 + k * 136);
    if (r.isZero(o, 32)) continue;
    deposits.push({ reserve: r.pubkey(o), ctokens: r.u64(o + 32) });
  }
  const borrows: KObligation["borrows"] = [];
  for (let k = 0; k < 5; k++) {
    const o = at(1208 + k * 200);
    if (r.isZero(o, 32)) continue;
    borrows.push({ reserve: r.pubkey(o), cumRate: r.bsf(o + 32), borrowedSf: r.sf(o + 88) });
  }
  return { deposits, borrows, elevationGroup: r.u8(at(2285)) };
}

export type KaminoResult = { ok: true; exposure: Exposure; solPrice: number } | { ok: false; reason: "unknown-reserve" | "no-price" | "no-debt" };

/**
 * Exposure of one obligation at the reserves' current prices (see ./exposure.ts). `solPrice` is the SOL reserve's
 * price, the reference the liquidation multiplier is applied to.
 */
export function kaminoExposure(
  ob: KObligation,
  reserves: Map<string, KReserve>,
  groups: Map<number, { lt: number }>,
  solPrice: number,
): KaminoResult {
  const g = ob.elevationGroup ? groups.get(ob.elevationGroup) : undefined;
  const e = emptyExposure();
  for (const d of ob.deposits) {
    if (d.ctokens === 0) continue;
    const r = reserves.get(d.reserve);
    if (!r) return { ok: false, reason: "unknown-reserve" };
    if (!(r.price > 0)) return { ok: false, reason: "no-price" };
    const total = r.available + r.borrowed - r.fees;
    const liquidity = r.ctokenSupply ? (d.ctokens * total) / r.ctokenSupply : 0;
    const v = (liquidity / 10 ** r.decimals) * r.price;
    const w = v * (g ? g.lt : r.liqThreshold);
    e.collateralUsd += v;
    if (isPartlySol(r.mint)) e.partlySolLeg = true;
    if (isSolGroup(r.mint)) e.collSol += w;
    else e.collOther += w;
  }
  for (const b of ob.borrows) {
    if (b.borrowedSf === 0) continue;
    const r = reserves.get(b.reserve);
    if (!r) return { ok: false, reason: "unknown-reserve" };
    if (!(r.price > 0)) return { ok: false, reason: "no-price" };
    const amount = b.borrowedSf * (b.cumRate ? r.cumBorrowRate / b.cumRate : 1);
    const v = (amount / 10 ** r.decimals) * r.price;
    const w = v * (g ? 1 : r.borrowFactor);
    e.debtUsd += v;
    if (isPartlySol(r.mint)) e.partlySolLeg = true;
    if (isSolGroup(r.mint)) e.debtSol += w;
    else e.debtOther += w;
  }
  if (!(e.debtUsd > 0)) return { ok: false, reason: "no-debt" };
  return { ok: true, exposure: e, solPrice };
}

/** Health factor as Kamino reports it (unhealthy borrow value / borrow-factor-adjusted debt); for parity checks. */
export function kaminoHealth(e: Exposure): { ltv: number; liquidationLtv: number; hf: number } {
  const debt = e.debtSol + e.debtOther;
  const unhealthy = e.collSol + e.collOther;
  return {
    ltv: e.collateralUsd > 0 ? debt / e.collateralUsd : Infinity,
    liquidationLtv: e.collateralUsd > 0 ? unhealthy / e.collateralUsd : 0,
    hf: debt > 0 ? unhealthy / debt : Infinity,
  };
}

// ---- Scope prices (what refresh_reserve writes before any liquidation) ----------------------------------------------
// Reserve.config.token_info.scope_configuration: price_feed (a Scope OraclePrices account) @5112 and price_chain
// [u16; 4] @5144 (u16::MAX ends the chain); the price is the product of the chain's entries. Offsets checked on
// mainnet bytes 2026-12-08: for every main-market reserve whose cached price was refreshed in the same second as its
// Scope entries, the chain product equals Reserve.liquidity.market_price_sf exactly (docs/lending-positions.md).
// The per-wallet view prices with it, so a reserve nobody refreshed for minutes is not read at a minutes-old price;
// the market-wide levels keep the cached price (one snapshot every ~3 h).
export const SCOPE_FEED_AT = 5112;
export const SCOPE_CHAIN_AT = 5144;

export function parseScopeConfig(bytes: Uint8Array): { feed: string | null; chain: number[] } {
  const r = new Le(bytes);
  if (r.length < RESERVE_SIZE) throw new Error("klend reserve: short account");
  const chain: number[] = [];
  for (let i = 0; i < 4; i++) {
    const c = r.u16(SCOPE_CHAIN_AT + 2 * i);
    if (c === 0xffff) break;
    chain.push(c);
  }
  return { feed: r.pubkeyOrNull(SCOPE_FEED_AT), chain };
}

/** Product of the chain's Scope entries and the oldest entry's time; null when the chain is empty or an entry is missing. */
export function scopeChainPrice(feed: Uint8Array, chain: number[]): { price: number; ts: number } | null {
  if (!chain.length) return null;
  let price = 1;
  let ts = Infinity;
  for (const i of chain) {
    const e = parseScopeEntry(feed, i);
    if (!e || !(e.price > 0)) return null;
    price *= e.price;
    ts = Math.min(ts, e.ts);
  }
  return { price, ts };
}

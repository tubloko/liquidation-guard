// Jupiter Lend (Fluid-style vaults) layouts, tick math and the per-position liquidation rule.
// Re-expressed from internal decoders: account layouts from the vaults IDL, ratio_at_tick from the official SDK
// @jup-ag/lend 0.4.0 (MIT, jup-ag maintainers; integer arithmetic kept identical), and the liquidation-tick rule of
// the program (vaults liquidate.rs get_ticks_from_oracle_price):
//   debt-per-collateral dpc = rate x vaultSupplyExchangePrice / vaultBorrowExchangePrice   (rate 1e15, raw units)
//   liquidation tick lt = tick_at_ratio(dpc x 2^48 / 1e15 x liquidationThreshold / 1000)
//   a position at tick T is liquidatable iff T > lt  <=>  ratio(T) / 2^48 > dpc / 1e15 x LT
// A vault holds one collateral token and one debt token. Raw amounts are normalised to 9 decimals for mints with
// fewer (vault exchange prices have 12 decimals). A position's tick-debt is supply x ratio(T) / 2^48 (its real debt is
// that minus dustDebtAmount); positions whose tick was liquidated are resolved by the program through branches, which
// we do not walk: they are counted as "in liquidation" and not drawn.
//
// The oracle rate is replaced by on-chain USD prices of the two mints (Kamino reserve prices / marginfi oracles):
// rate = price(collateral) / price(debt) in raw units. See docs/lending-levels.md for the measured difference.
import { Le, TWO_48 } from "./bytes.ts";
import { emptyExposure, type Exposure } from "./exposure.ts";
import { isPartlySol, isSolGroup } from "./groups.ts";

export const JLEND_VAULTS_PROGRAM = "jupr81YtYssSyPt8jbnGuiWon5f6x9TcDEFxYe3Bdzi";
/** Anchor discriminators (sha256("account:<Name>")[0..8]) in base58, for memcmp filters. */
export const DISC = {
  position: "VZMoMoKgZQb",
  tick: "WVzaTvZ8cUr",
  vaultConfig: "HcgzY9wQbFa",
  vaultState: "fGKsWeCxBaF",
  vaultMetadata: "ibexC3fKvYG",
} as const;
/** Position bytes 8..71 (vaultId .. dustDebtAmount). */
export const POSITION_SLICE = { offset: 8, length: 63 } as const;
/** Tick bytes 8..27 (vaultId, tick, isLiquidated, totalIds, rawDebt). */
export const TICK_SLICE = { offset: 8, length: 19 } as const;

export const MIN_TICK = -16383;
export const MAX_TICK = 16383;
const EX_PREC = 1e12;

// ---- tick math (SDK getRatioAtTick, integer-exact) -------------------------------------------------------------
const F = [
  18446744073709551616n, 18419115400608638658n, 18391528108445969703n, 18336477419114433396n, 18226869890870665593n,
  18009616477100071088n, 17582847377087825313n, 16759408633341240198n, 15226414841393184936n, 12568272644527235157n,
  8563108841104354677n, 3975055583337633975n, 856577552520149366n, 39775317560084773n, 85764505686420n, 398745188n,
];
const U128_MAX = (1n << 128n) - 1n;

/** Debt/collateral ratio of a tick, X48 fixed point (2^48 = ratio 1). */
export function ratioAtTick(tick: number): bigint {
  if (!Number.isInteger(tick) || tick < MIN_TICK || tick > MAX_TICK) throw new Error("tick out of range");
  const a = Math.abs(tick);
  let f = a & 1 ? F[1] : F[0];
  for (let i = 1; i < 15; i++) if (a & (1 << i)) f = (f * F[i + 1]) >> 64n;
  let prec = 0n;
  if (tick > 0) {
    f = U128_MAX / f;
    if (f % 65536n !== 0n) prec = 1n;
  }
  return (f >> 16n) + prec;
}

// ---- layouts ------------------------------------------------------------------------------------------------------
export interface JVault {
  vaultId: number;
  liquidationThreshold: number; // fraction (per-mille / 1000)
  liquidationPenalty?: number; // fraction
  vaultType: number;
  supplyToken: string;
  borrowToken: string;
  supplyDecimals: number;
  borrowDecimals: number;
  vaultSupplyExchangePrice: number;
  vaultBorrowExchangePrice: number;
  topmostTick: number;
}

export function parseVaultConfig(b: Uint8Array) {
  const r = new Le(b);
  return {
    vaultId: r.u16(8),
    liquidationThreshold: r.u16(16) / 1000,
    /** VaultConfig.liquidation_penalty (u16 @22, 1e4 = 100%): the collateral bonus on each $ repaid (vaults IDL; equal
     *  to reward / repaid in 1,609 of 1,609 recorded liquidations, docs/liq-cost.md). */
    liquidationPenalty: r.u16(22) / 1e4,
    vaultType: r.u8(25),
    supplyToken: r.pubkey(154),
    borrowToken: r.pubkey(186),
  };
}
export function parseVaultState(b: Uint8Array) {
  const r = new Le(b);
  return { vaultId: r.u16(8), topmostTick: r.i32(11), vaultSupplyExchangePrice: r.u64(99), vaultBorrowExchangePrice: r.u64(107) };
}
export function parseVaultMetadata(b: Uint8Array) {
  const r = new Le(b);
  return { vaultId: r.u16(8), supplyDecimals: r.u8(42), borrowDecimals: r.u8(43) };
}

export interface JPosition {
  vaultId: number;
  /** Position number inside the vault (not an address; never published). */
  nftId: number;
  supplyOnly: boolean;
  tick: number;
  tickId: number;
  supplyRaw: bigint;
  dustDebtRaw: bigint;
}
/** Parses a full Position account or the POSITION_SLICE. The position mint (bytes 6..38 of the slice) is not kept. */
export function parsePosition(b: Uint8Array): JPosition {
  const r = new Le(b);
  const o = b.length === POSITION_SLICE.length ? 0 : 8;
  return {
    vaultId: r.u16(o),
    nftId: r.u32(o + 2),
    supplyOnly: r.u8(o + 38) === 1,
    tick: r.i32(o + 39),
    tickId: r.u32(o + 43),
    supplyRaw: r.u64n(o + 47),
    dustDebtRaw: r.u64n(o + 55),
  };
}

export interface JTick { vaultId: number; tick: number; isLiquidated: boolean; totalIds: number }
export function parseTick(b: Uint8Array): JTick {
  const r = new Le(b);
  const o = b.length === TICK_SLICE.length ? 0 : 8;
  return { vaultId: r.u16(o), tick: r.i32(o + 2), isLiquidated: r.u8(o + 6) === 1, totalIds: r.u32(o + 7) };
}
export const tickKey = (vaultId: number, tick: number) => `${vaultId}:${tick}`;

/** Raw units per whole token: amounts are normalised to 9 decimals for mints with fewer. */
const rawPerToken = (dec: number) => (dec < 9 ? 1e9 : 10 ** dec);

export type JlendResult =
  | { ok: true; exposure: Exposure }
  | { ok: false; reason: "supply-only" | "liquidated-tick" | "no-price" | "not-sol" | "vault-type" | "no-debt" };

/**
 * Exposure of one position. `tickState(vault, tick)` is the tick account (undefined if absent: a tick with debt always
 * has an account, so absent = treated as current). Prices: USD per whole token, by mint.
 */
export function jlendExposure(p: JPosition, v: JVault, tickState: JTick | undefined, price: (mint: string) => number | undefined): JlendResult {
  if (p.supplyOnly || p.tick === MIN_TICK) return { ok: false, reason: "supply-only" };
  if (v.vaultType !== 0 && v.vaultType !== 1) return { ok: false, reason: "vault-type" }; // 2, 3: not plain vaults (not in Jupiter's vault list)
  if (tickState && (tickState.isLiquidated || tickState.totalIds > p.tickId)) return { ok: false, reason: "liquidated-tick" };
  const colSol = isSolGroup(v.supplyToken);
  const debtSol = isSolGroup(v.borrowToken);
  // A JLP leg (JLP/SOL, JLP/USDC, ...): priced and counted, but flagged so the aggregation does not draw it.
  const partly = isPartlySol(v.supplyToken) || isPartlySol(v.borrowToken);
  if (!colSol && !debtSol && !partly) return { ok: false, reason: "not-sol" };
  const pc = price(v.supplyToken);
  const pd = price(v.borrowToken);
  if (!(pc && pc > 0 && pd && pd > 0)) return { ok: false, reason: "no-price" };
  const ratio = Number(ratioAtTick(p.tick)) / TWO_48;
  const supply = Number(p.supplyRaw);
  const tickDebtRaw = supply * ratio;
  const debtRaw = Math.max(0, tickDebtRaw - Number(p.dustDebtRaw));
  if (!(debtRaw > 0)) return { ok: false, reason: "no-debt" };
  const colTokens = (supply * v.vaultSupplyExchangePrice) / EX_PREC / rawPerToken(v.supplyDecimals);
  const toDebtUsd = (raw: number) => ((raw * v.vaultBorrowExchangePrice) / EX_PREC / rawPerToken(v.borrowDecimals)) * pd;
  const e = emptyExposure();
  if (partly) e.partlySolLeg = true;
  e.collateralUsd = colTokens * pc;
  e.debtUsd = toDebtUsd(debtRaw);
  const collW = e.collateralUsd * v.liquidationThreshold;
  const debtW = toDebtUsd(tickDebtRaw); // the tick ratio, not the dust-reduced debt, decides liquidation
  if (colSol) e.collSol = collW;
  else e.collOther = collW;
  if (debtSol) e.debtSol = debtW;
  else e.debtOther = debtW;
  return { ok: true, exposure: e };
}

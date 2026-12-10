// GMTrade Position and Market decoders. Offsets are computed from the on-chain Anchor IDL (both types are bytemuck,
// repr C; the IDL's explicit padding fields keep every u128 on a 16-byte boundary, so the layout has no implicit
// padding) and checked against real accounts: sizes 680 / 9176, every Position.store = the Store, every market's PDA
// ["market", store, market_token_mint] = its address (103 / 103). Provenance: docs/gmtrade.md.
import { Le } from "../lending/bytes.ts";
import { DISC, MARKET_SIZE, POSITION_SIZE } from "./constants.ts";

export type Side = "long" | "short";

export interface GmPosition {
  pubkey: string;
  store: string;
  owner: string;
  /** Market token mint (the market's id; the Market account is the PDA ["market", store, market_token]). */
  marketToken: string;
  collateralToken: string;
  /** Position.kind: 1 = long, 2 = short (GMTrade's keeper API reports kind "short" for kind 2 accounts; long = 1). */
  side: Side;
  increasedAt: number;
  decreasedAt: number;
  /** Raw index-token units. */
  sizeInTokens: bigint;
  /** Raw collateral-token units. */
  collateralAmount: bigint;
  /** USD x 1e20. */
  sizeInUsd: bigint;
  /** Cumulative borrowing factor at the last update (x 1e20). */
  borrowingFactor: bigint;
  /** Funding fee amount per size at the last update (collateral units per USD x 1e30). */
  fundingFeeAmountPerSize: bigint;
}

/** A pool entry: one value per collateral token. In a "pure" pool (long token = short token) both halves are kept in
 *  `long`, so the value per collateral side is long / 2 (observed on chain, docs/gmtrade.md "pure pools"). */
export interface Pool { pure: boolean; long: bigint; short: bigint }

export interface GmMarket {
  pubkey: string;
  name: string;
  store: string;
  marketToken: string;
  indexToken: string;
  longToken: string;
  shortToken: string;
  cfg: {
    minCollateralValue: bigint;
    minCollateralFactorForLiquidation: bigint;
    marketClosedMinCollateralFactorForLiquidation: bigint;
    maxPositionImpactFactorForLiquidations: bigint;
    orderFeeFactorForPositiveImpact: bigint;
    /** Liquidation fee factor (x 1e20): GMX v2 config next to the liquidation fee receiver factor (0.99). Equals
     *  liquidation fee / size in 300 of 300 recent liquidation TradeEvents (2026-12-09, test/fixtures/liq-cost). */
    liquidationFeeFactor: bigint;
    orderFeeFactorForNegativeImpact: bigint;
    borrowingFeeFactor: Record<Side, bigint>;
    borrowingFeeExponent: Record<Side, bigint>;
    borrowingFeeOptimalUsage: Record<Side, bigint>;
    borrowingFeeBase: Record<Side, bigint>;
    borrowingFeeAboveOptimal: Record<Side, bigint>;
    reserveFactor: bigint;
    openInterestReserveFactor: bigint;
    fundingFeeExponent: bigint;
    fundingFeeMaxFactorPerSecond: bigint;
    fundingFeeMinFactorPerSecond: bigint;
    fundingFeeIncreaseFactorPerSecond: bigint;
    fundingFeeDecreaseFactorPerSecond: bigint;
    fundingFeeThresholdForStableFunding: bigint;
    fundingFeeThresholdForDecreaseFunding: bigint;
    marketClosedBorrowingFeeBase: bigint;
    marketClosedBorrowingFeeAboveOptimal: bigint;
  };
  pools: {
    primary: Pool;
    openInterest: Record<Side, Pool>;
    openInterestInTokens: Record<Side, Pool>;
    /** Cumulative borrowing factor: `long` = for longs, `short` = for shorts (x 1e20). */
    borrowingFactor: Pool;
    fundingAmountPerSize: Record<Side, Pool>;
    claimableFundingAmountPerSize: Record<Side, Pool>;
  };
  /** Unix seconds of the last borrowing / funding update of the market. */
  clocks: { borrowing: number; funding: number };
  /** Signed funding factor per second (x 1e20): > 0 longs pay shorts, < 0 shorts pay longs. */
  fundingFactorPerSecond: bigint;
}

// ---- offsets (account bytes, discriminator included) -------------------------------------------------------------
export const POS = {
  store: 10, kind: 42, owner: 56, marketToken: 88, collateralToken: 120,
  increasedAt: 160, decreasedAt: 176, sizeInTokens: 184, collateralAmount: 200, sizeInUsd: 216, borrowingFactor: 232, fundingFeeAmountPerSize: 248,
} as const;

/** Start of each PoolStorage (rev u64, padding 8, Pool { is_pure u8, padding 15, long u128, short u128 }). */
export const POOL_AT = {
  primary: 1960,
  oiLong: 2152, oiShort: 2216, oiTokensLong: 2280, oiTokensShort: 2344,
  borrowingFactor: 2472,
  fundingLong: 2536, fundingShort: 2600, claimableLong: 2664, claimableShort: 2728,
} as const;

export const MKT = {
  name: 24, marketToken: 88, indexToken: 120, longToken: 152, shortToken: 184, store: 216,
  minCollateralValue: 376, maxPositionImpactFactorForLiquidations: 472,
  orderFeeFactorForPositiveImpact: 552, orderFeeFactorForNegativeImpact: 568, liquidationFeeFactor: 600,
  borrowingFeeFactorLong: 664, borrowingFeeFactorShort: 680, borrowingFeeExponentLong: 696, borrowingFeeExponentShort: 712,
  borrowingFeeOptimalUsageLong: 728, borrowingFeeOptimalUsageShort: 744, borrowingFeeBaseLong: 760, borrowingFeeBaseShort: 776,
  borrowingFeeAboveOptimalLong: 792, borrowingFeeAboveOptimalShort: 808,
  fundingFeeExponent: 824, fundingFeeMaxFactorPerSecond: 856, fundingFeeMinFactorPerSecond: 872, fundingFeeIncreaseFactorPerSecond: 888,
  fundingFeeDecreaseFactorPerSecond: 904, fundingFeeThresholdForStableFunding: 920, fundingFeeThresholdForDecreaseFunding: 936,
  reserveFactor: 952, openInterestReserveFactor: 968,
  marketClosedBorrowingFeeBase: 1288, marketClosedBorrowingFeeAboveOptimal: 1304,
  minCollateralFactorForLiquidation: 1256, marketClosedMinCollateralFactorForLiquidation: 1272,
  clockBorrowing: 4032, clockFunding: 4040, fundingFactorPerSecond: 4136,
} as const;

const hasDisc = (b: Uint8Array, d: Uint8Array) => d.every((x, i) => b[i] === x);

export function decodePosition(pubkey: string, b: Uint8Array): GmPosition {
  if (b.length !== POSITION_SIZE || !hasDisc(b, DISC.position)) throw new Error("not a GMTrade Position account");
  const r = new Le(b);
  const kind = r.u8(POS.kind);
  if (kind !== 1 && kind !== 2) throw new Error(`unknown position kind ${kind}`);
  return {
    pubkey,
    store: r.pubkey(POS.store),
    owner: r.pubkey(POS.owner),
    marketToken: r.pubkey(POS.marketToken),
    collateralToken: r.pubkey(POS.collateralToken),
    side: kind === 1 ? "long" : "short",
    increasedAt: r.i64(POS.increasedAt),
    decreasedAt: r.i64(POS.decreasedAt),
    sizeInTokens: r.u128n(POS.sizeInTokens),
    collateralAmount: r.u128n(POS.collateralAmount),
    sizeInUsd: r.u128n(POS.sizeInUsd),
    borrowingFactor: r.u128n(POS.borrowingFactor),
    fundingFeeAmountPerSize: r.u128n(POS.fundingFeeAmountPerSize),
  };
}

function pool(r: Le, at: number): Pool {
  return { pure: r.u8(at + 16) !== 0, long: r.u128n(at + 32), short: r.u128n(at + 48) };
}

export function decodeMarket(pubkey: string, b: Uint8Array): GmMarket {
  if (b.length !== MARKET_SIZE || !hasDisc(b, DISC.market)) throw new Error("not a GMTrade Market account");
  const r = new Le(b);
  const nameBytes = b.subarray(MKT.name, MKT.name + 64);
  const end = nameBytes.indexOf(0);
  const both = (l: number, s: number): Record<Side, bigint> => ({ long: r.u128n(l), short: r.u128n(s) });
  return {
    pubkey,
    name: new TextDecoder().decode(end < 0 ? nameBytes : nameBytes.subarray(0, end)),
    store: r.pubkey(MKT.store),
    marketToken: r.pubkey(MKT.marketToken),
    indexToken: r.pubkey(MKT.indexToken),
    longToken: r.pubkey(MKT.longToken),
    shortToken: r.pubkey(MKT.shortToken),
    cfg: {
      minCollateralValue: r.u128n(MKT.minCollateralValue),
      minCollateralFactorForLiquidation: r.u128n(MKT.minCollateralFactorForLiquidation),
      marketClosedMinCollateralFactorForLiquidation: r.u128n(MKT.marketClosedMinCollateralFactorForLiquidation),
      maxPositionImpactFactorForLiquidations: r.u128n(MKT.maxPositionImpactFactorForLiquidations),
      orderFeeFactorForPositiveImpact: r.u128n(MKT.orderFeeFactorForPositiveImpact),
      orderFeeFactorForNegativeImpact: r.u128n(MKT.orderFeeFactorForNegativeImpact),
      liquidationFeeFactor: r.u128n(MKT.liquidationFeeFactor),
      borrowingFeeFactor: both(MKT.borrowingFeeFactorLong, MKT.borrowingFeeFactorShort),
      borrowingFeeExponent: both(MKT.borrowingFeeExponentLong, MKT.borrowingFeeExponentShort),
      borrowingFeeOptimalUsage: both(MKT.borrowingFeeOptimalUsageLong, MKT.borrowingFeeOptimalUsageShort),
      borrowingFeeBase: both(MKT.borrowingFeeBaseLong, MKT.borrowingFeeBaseShort),
      borrowingFeeAboveOptimal: both(MKT.borrowingFeeAboveOptimalLong, MKT.borrowingFeeAboveOptimalShort),
      reserveFactor: r.u128n(MKT.reserveFactor),
      openInterestReserveFactor: r.u128n(MKT.openInterestReserveFactor),
      fundingFeeExponent: r.u128n(MKT.fundingFeeExponent),
      fundingFeeMaxFactorPerSecond: r.u128n(MKT.fundingFeeMaxFactorPerSecond),
      fundingFeeMinFactorPerSecond: r.u128n(MKT.fundingFeeMinFactorPerSecond),
      fundingFeeIncreaseFactorPerSecond: r.u128n(MKT.fundingFeeIncreaseFactorPerSecond),
      fundingFeeDecreaseFactorPerSecond: r.u128n(MKT.fundingFeeDecreaseFactorPerSecond),
      fundingFeeThresholdForStableFunding: r.u128n(MKT.fundingFeeThresholdForStableFunding),
      fundingFeeThresholdForDecreaseFunding: r.u128n(MKT.fundingFeeThresholdForDecreaseFunding),
      marketClosedBorrowingFeeBase: r.u128n(MKT.marketClosedBorrowingFeeBase),
      marketClosedBorrowingFeeAboveOptimal: r.u128n(MKT.marketClosedBorrowingFeeAboveOptimal),
    },
    pools: {
      primary: pool(r, POOL_AT.primary),
      openInterest: { long: pool(r, POOL_AT.oiLong), short: pool(r, POOL_AT.oiShort) },
      openInterestInTokens: { long: pool(r, POOL_AT.oiTokensLong), short: pool(r, POOL_AT.oiTokensShort) },
      borrowingFactor: pool(r, POOL_AT.borrowingFactor),
      fundingAmountPerSize: { long: pool(r, POOL_AT.fundingLong), short: pool(r, POOL_AT.fundingShort) },
      claimableFundingAmountPerSize: { long: pool(r, POOL_AT.claimableLong), short: pool(r, POOL_AT.claimableShort) },
    },
    clocks: { borrowing: r.i64(MKT.clockBorrowing), funding: r.i64(MKT.clockFunding) },
    fundingFactorPerSecond: r.i128n(MKT.fundingFactorPerSecond),
  };
}

// Raw-byte decoders for Jupiter Perps accounts (no Anchor). Offsets follow the program IDL and were
// checked against live accounts on 2026-12-01: Position is 216 bytes (IDL 210 + 6 unread tail bytes),
// Custody fields are read up to byte 1060. USD values and prices are integers x1e6; rates x1e9.
import { Reader, hex } from "./bytes.ts";

/** sha256("account:<Name>")[:8] */
export const DISC = {
  Position: hex("aabc8fe47a40f7d0"),
  Custody: hex("01b830515d833f91"),
  Pool: hex("f19a6d0411b16dbc"),
};
/** base58 of DISC.Position, for getProgramAccounts memcmp filters. */
export const POSITION_DISC_B58 = "VZMoMoKgZQb";

export type Side = "long" | "short";

export interface FundingRateState { cumulativeInterestRate: bigint; lastUpdate: bigint; hourlyFundingDbps: bigint }

export interface Position {
  owner: string; pool: string; custody: string; collateralCustody: string;
  openTime: bigint; updateTime: bigint;
  side: Side;
  price: bigint; sizeUsd: bigint; collateralUsd: bigint; realisedPnlUsd: bigint;
  cumulativeInterestSnapshot: bigint; lockedAmount: bigint;
}

export const POSITION_OFFSETS = {
  owner: 8, pool: 40, custody: 72, collateralCustody: 104, openTime: 136, updateTime: 144, side: 152,
  price: 153, sizeUsd: 161, collateralUsd: 169, realisedPnlUsd: 177, cumulativeInterestSnapshot: 185, lockedAmount: 201,
} as const;

export function decodePosition(bytes: Uint8Array): Position {
  const r = new Reader(bytes);
  if (!r.startsWith(DISC.Position)) throw new Error("not a Position account");
  const o = POSITION_OFFSETS;
  return {
    owner: r.pubkey(o.owner), pool: r.pubkey(o.pool), custody: r.pubkey(o.custody), collateralCustody: r.pubkey(o.collateralCustody),
    openTime: r.i64(o.openTime), updateTime: r.i64(o.updateTime),
    side: r.u8(o.side) === 1 ? "long" : "short",
    price: r.u64(o.price), sizeUsd: r.u64(o.sizeUsd), collateralUsd: r.u64(o.collateralUsd),
    realisedPnlUsd: r.i64(o.realisedPnlUsd), cumulativeInterestSnapshot: r.u128(o.cumulativeInterestSnapshot),
    lockedAmount: r.u64(o.lockedAmount),
  };
}

/** The part of a position the liquidation math needs (no owner): used by the market snapshot. */
export type PositionCore = Pick<Position, "side" | "price" | "sizeUsd" | "collateralUsd" | "cumulativeInterestSnapshot">;

/** Slice used by the collector's getProgramAccounts: dataSlice {offset: 152, length: 49}. */
export const CORE_SLICE = { offset: 152, length: 49 } as const;
export function decodePositionCore(slice: Uint8Array): PositionCore {
  const r = new Reader(slice);
  return {
    side: r.u8(0) === 1 ? "long" : "short",
    price: r.u64(1), sizeUsd: r.u64(9), collateralUsd: r.u64(17),
    cumulativeInterestSnapshot: r.u128(33),
  };
}

export interface Custody {
  pool: string; mint: string; decimals: number; isStable: boolean;
  oracle: { oracleAccount: string; maxPriceAgeSec: number };
  pricing: { tradeImpactFeeScalar: bigint; maxLeverage: bigint };
  assets: { owned: bigint; locked: bigint };
  fundingRateState: FundingRateState;
  decreasePositionBps: bigint;
  jumpRateState: { minRateBps: bigint; maxRateBps: bigint; targetRateBps: bigint; targetUtilizationRate: bigint };
  debt: bigint; borrowLendInterestsAccured: bigint;
}

export const CUSTODY_OFFSETS = {
  pool: 8, mint: 40, decimals: 104, isStable: 105, oracleAccount: 106, maxPriceAgeSec: 147,
  tradeImpactFeeScalar: 151, maxLeverage: 175,
  assets: 214, // feesReserves, owned, locked, ... (u64 each)
  fundingRateState: 262, // cumulativeInterestRate u128 @262, lastUpdate i64 @278, hourlyFundingDbps u64 @286
  decreasePositionBps: 304, jumpRateState: 352, debt: 1004, borrowLendInterestsAccured: 1020,
} as const;
export const CUSTODY_MIN_LEN = 1060;

export function decodeCustody(bytes: Uint8Array): Custody {
  const r = new Reader(bytes);
  if (!r.startsWith(DISC.Custody)) throw new Error("not a Custody account");
  if (bytes.length < CUSTODY_MIN_LEN) throw new Error(`custody too short: ${bytes.length}`);
  const o = CUSTODY_OFFSETS, f = o.fundingRateState, j = o.jumpRateState;
  return {
    pool: r.pubkey(o.pool), mint: r.pubkey(o.mint), decimals: r.u8(o.decimals), isStable: r.u8(o.isStable) === 1,
    oracle: { oracleAccount: r.pubkey(o.oracleAccount), maxPriceAgeSec: r.u32(o.maxPriceAgeSec) },
    pricing: { tradeImpactFeeScalar: r.u64(o.tradeImpactFeeScalar), maxLeverage: r.u64(o.maxLeverage) },
    assets: { owned: r.u64(o.assets + 8), locked: r.u64(o.assets + 16) },
    fundingRateState: { cumulativeInterestRate: r.u128(f), lastUpdate: r.i64(f + 16), hourlyFundingDbps: r.u64(f + 24) },
    decreasePositionBps: r.u64(o.decreasePositionBps),
    jumpRateState: { minRateBps: r.u64(j), maxRateBps: r.u64(j + 8), targetRateBps: r.u64(j + 16), targetUtilizationRate: r.u64(j + 24) },
    debt: r.u128(o.debt), borrowLendInterestsAccured: r.u128(o.borrowLendInterestsAccured),
  };
}

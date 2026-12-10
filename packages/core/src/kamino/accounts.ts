// The klend account fields a repay / deposit transaction needs, on top of the amounts and prices src/lending/kamino.ts
// already decodes. Offsets from the klend IDL 1.25.0 types (Reserve 8624 B, Obligation 3344 B; zero-copy, repr(C), the
// 8-byte Anchor discriminator first), checked against mainnet bytes and Kamino's own transactions (docs/kamino-actions.md).
import { Le, TWO_60 } from "../lending/bytes.ts";
import { OBLIGATION_SIZE, RESERVE_SIZE } from "../lending/kamino.ts";

export interface ReserveRefs {
  address: string;
  market: string;
  /** Reserve.farm_collateral / farm_debt (null = no farm). */
  farmCollateral: string | null;
  farmDebt: string | null;
  mint: string;
  /** Reserve.liquidity.supply_vault: where repaid / deposited tokens go. */
  supplyVault: string;
  /** Reserve.liquidity.token_program (SPL Token or Token-2022). */
  tokenProgram: string;
  decimals: number;
  collateralMint: string;
  collateralSupplyVault: string;
  /** refresh_reserve oracle accounts from Reserve.config.token_info (null = not configured). */
  pyth: string | null;
  switchboardPrice: string | null;
  switchboardTwap: string | null;
  scope: string | null;
  /** Reserve.config.status: 0 = active. */
  status: number;
  /** Reserve.config.debt_term_seconds: > 0 = fixed-term debt (early repay may cost remaining interest; not supported). */
  debtTermSeconds: number;
}

export const RESERVE_AT = {
  market: 32,
  farmCollateral: 64,
  farmDebt: 96,
  mint: 128,
  supplyVault: 160,
  decimals: 272,
  tokenProgram: 408,
  collateralMint: 2560,
  collateralSupplyVault: 2600,
  status: 4856,
  debtTermSeconds: 5784,
  scope: 5112,
  switchboardPrice: 5160,
  switchboardTwap: 5192,
  pyth: 5224,
} as const;

export function parseReserveRefs(address: string, bytes: Uint8Array): ReserveRefs {
  if (bytes.length !== RESERVE_SIZE) throw new Error("klend reserve: unexpected size");
  const r = new Le(bytes);
  const A = RESERVE_AT;
  return {
    address,
    market: r.pubkey(A.market),
    farmCollateral: r.pubkeyOrNull(A.farmCollateral),
    farmDebt: r.pubkeyOrNull(A.farmDebt),
    mint: r.pubkey(A.mint),
    supplyVault: r.pubkey(A.supplyVault),
    tokenProgram: r.pubkey(A.tokenProgram),
    decimals: r.u64(A.decimals),
    collateralMint: r.pubkey(A.collateralMint),
    collateralSupplyVault: r.pubkey(A.collateralSupplyVault),
    pyth: r.pubkeyOrNull(A.pyth),
    switchboardPrice: r.pubkeyOrNull(A.switchboardPrice),
    switchboardTwap: r.pubkeyOrNull(A.switchboardTwap),
    scope: r.pubkeyOrNull(A.scope),
    status: r.u8(A.status),
    debtTermSeconds: r.u64(A.debtTermSeconds),
  };
}

export interface ObligationRefs {
  address: string;
  market: string;
  owner: string;
  /** In slot order (the order refresh_obligation expects). */
  deposits: { reserve: string; ctokens: bigint }[];
  borrows: { reserve: string; borrowedSf: bigint }[];
  elevationGroup: number;
  /** Obligation.referrer (null = none). */
  referrer: string | null;
}

export const OBLIGATION_AT = {
  market: 32,
  owner: 64,
  deposits: 96,
  depositSize: 136,
  borrows: 1208,
  borrowSize: 200,
  borrowedSf: 88,
  depositedValueSf: 1192,
  bfAdjustedDebtSf: 2208,
  borrowedMarketValueSf: 2224,
  unhealthyBorrowValueSf: 2256,
  elevationGroup: 2285,
  referrer: 2288,
} as const;

export function parseObligationRefs(address: string, bytes: Uint8Array): ObligationRefs {
  if (bytes.length !== OBLIGATION_SIZE) throw new Error("klend obligation: unexpected size");
  const r = new Le(bytes);
  const A = OBLIGATION_AT;
  const deposits: ObligationRefs["deposits"] = [];
  for (let k = 0; k < 8; k++) {
    const o = A.deposits + k * A.depositSize;
    if (r.isZero(o, 32)) continue;
    deposits.push({ reserve: r.pubkey(o), ctokens: r.u64n(o + 32) });
  }
  const borrows: ObligationRefs["borrows"] = [];
  for (let k = 0; k < 5; k++) {
    const o = A.borrows + k * A.borrowSize;
    if (r.isZero(o, 32)) continue;
    borrows.push({ reserve: r.pubkey(o), borrowedSf: r.u128n(o + A.borrowedSf) });
  }
  return {
    address,
    market: r.pubkey(A.market),
    owner: r.pubkey(A.owner),
    deposits,
    borrows,
    elevationGroup: r.u8(A.elevationGroup),
    referrer: r.pubkeyOrNull(A.referrer),
  };
}

/**
 * The values refresh_obligation stores (USD): what Kamino's program itself computed at the last refresh. Read from the
 * obligation as returned by a simulation whose last instructions refresh it after the action.
 */
export function obligationValues(bytes: Uint8Array): { depositedUsd: number; bfAdjustedDebtUsd: number; borrowedUsd: number; unhealthyUsd: number; buffer: number | null } {
  if (bytes.length !== OBLIGATION_SIZE) throw new Error("klend obligation: unexpected size");
  const r = new Le(bytes);
  const sf = (o: number) => Number(r.u128n(o)) / TWO_60;
  const A = OBLIGATION_AT;
  const debt = sf(A.bfAdjustedDebtSf);
  const unhealthy = sf(A.unhealthyBorrowValueSf);
  return {
    depositedUsd: sf(A.depositedValueSf),
    bfAdjustedDebtUsd: debt,
    borrowedUsd: sf(A.borrowedMarketValueSf),
    unhealthyUsd: unhealthy,
    buffer: unhealthy > 0 ? 1 - debt / unhealthy : null,
  };
}

/** Every reserve of the obligation, deposits first then borrows, each once (slot order). */
export function obligationReserves(o: Pick<ObligationRefs, "deposits" | "borrows">): string[] {
  return [...new Set([...o.deposits.map((d) => d.reserve), ...o.borrows.map((b) => b.reserve)])];
}

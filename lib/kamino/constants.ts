// Kamino Lend (klend) actions: program ids, instruction discriminators and limits of the two transactions this app
// builds for a Kamino obligation (repay part of a debt, add collateral). Dependency-free: the /api/rpc structural check
// (Edge) imports it. Interface facts only, from the klend IDL 1.25.0 shipped in @kamino-finance/klend-sdk 14.0.1 (MIT)
// and from Kamino's own mainnet transactions (docs/kamino-actions.md); klend itself is BUSL-1.1 and no code of it is used.
export const KLEND_PROGRAM_ID = "KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD";
export const FARMS_PROGRAM_ID = "FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr";
export const SYSVAR_INSTRUCTIONS_ID = "Sysvar1nstructions1111111111111111111111111";
export const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

/** sha256("global:<name>")[0..8] (Anchor). test/kaminoActions.test.ts recomputes them. */
export const KDISC = {
  refreshReserve: Uint8Array.from([0x02, 0xda, 0x8a, 0xeb, 0x4f, 0xc9, 0x19, 0x66]),
  refreshObligation: Uint8Array.from([0x21, 0x84, 0x93, 0xe4, 0x97, 0xc0, 0x48, 0x59]),
  repayV2: Uint8Array.from([0x74, 0xae, 0xd5, 0x4c, 0xb4, 0x35, 0xd2, 0x90]),
  depositV2: Uint8Array.from([0xd8, 0xe0, 0xbf, 0x1b, 0xcc, 0x97, 0x66, 0xaf]),
} as const;

/** klend's "repay the whole debt" amount (u64::MAX): the program repays exactly what is owed at that slot. */
export const U64_MAX = (1n << 64n) - 1n;

/** Account counts: repay V2 = 9 repay accounts + 2 farm accounts + market authority + farms program (+ the
 *  obligation's deposit reserves, writable, when it is in an elevation group); deposit V2 = 14 + 2 + farms program. */
export const REPAY_V2_ACCOUNTS = 13;
export const DEPOSIT_V2_ACCOUNTS = 17;
export const REFRESH_RESERVE_ACCOUNTS = 6;
/** klend obligations hold at most 8 deposits and 5 borrows. */
export const MAX_OBLIGATION_RESERVES = 13;

/** Compute: refreshing every reserve of an obligation twice (before and after the action) costs far more than the
 *  perps request. Measured on mainnet simulations (docs/kamino-actions.md); the guard refuses anything above. */
export const KAMINO_MAX_CU_LIMIT = 1_000_000;
export const KAMINO_CU_BASE = 120_000;
export const KAMINO_CU_PER_REFRESH = 45_000;
export const KAMINO_CU_PRICE_MICROLAMPORTS = 50_000;
/** Lamports the owner keeps free besides a wrapped SOL amount: wSOL account rent (refunded in the same transaction)
 *  plus fees and a margin. */
export const KAMINO_SOL_RESERVE_LAMPORTS = 5_000_000n;

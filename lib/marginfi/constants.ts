// marginfi v2 actions: program id, main group, instruction discriminators and limits of the two transactions this app
// builds for a marginfi account of the main group (repay part of a debt, add collateral). Dependency-free: the /api/rpc
// structural check (Edge) imports it. Interface facts from the marginfi IDL 0.1.12 (shipped in @0dotxyz/p0-ts-sdk 2.12.0,
// MIT), the marginfi-v2 program source (Apache-2.0, main @ eaec844) and marginfi's own mainnet transactions
// (docs/marginfi-actions.md).
export const MARGINFI_PROGRAM_ID = "MFv2hWf31Z9kbCa1snEPYctwafyhdvnV7FZnsebVacA";
/** The only group actions are offered for (the group the Borrow positions card reads). */
export const MARGINFI_MAIN_GROUP = "4qp6Fx6tnZkY5Wropq9wUYgtFxXKwE6viZxFHg3rdAG8";
export const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

/** sha256("global:<name>")[0..8] (Anchor). test/marginfiActions.test.ts recomputes them. */
export const MDISC = {
  deposit: Uint8Array.from([171, 94, 235, 103, 82, 64, 212, 140]), // lending_account_deposit(amount u64, deposit_up_to_limit Option<bool>)
  repay: Uint8Array.from([79, 209, 172, 177, 222, 51, 173, 151]), //   lending_account_repay(amount u64, repay_all Option<bool>)
  pulseHealth: Uint8Array.from([186, 52, 117, 97, 34, 74, 39, 253]), // lending_account_pulse_health() (simulation script only)
} as const;

/** lending_account_repay / _deposit: group, marginfi_account, authority, bank, signer_token_account, liquidity_vault,
 *  token_program (+ the mint, read-only, first remaining account, when the token program is Token-2022). */
export const ACTION_ACCOUNTS = 7;

/** Compute: a plain repay / deposit used 45k-58k CU in marginfi's own transactions (compute budget included);
 *  the SOL wrap / close adds a little. Measured on mainnet simulations (docs/marginfi-actions.md); the structural
 *  check refuses a limit above MARGINFI_MAX_CU_LIMIT. */
export const MARGINFI_CU_LIMIT = 100_000;
export const MARGINFI_CU_LIMIT_SOL = 130_000;
export const MARGINFI_MAX_CU_LIMIT = 200_000;
export const MARGINFI_CU_PRICE_MICROLAMPORTS = 50_000;
/** Lamports the owner keeps free besides a wrapped SOL amount (wSOL account rent, refunded in the same transaction,
 *  plus fees and a margin). */
export const MARGINFI_SOL_RESERVE_LAMPORTS = 5_000_000n;

/** MarginfiAccount.account_flags that block an action by the owner (marginfi type-crate user_account.rs). */
export const ACCOUNT_BLOCKING_FLAGS =
  (1n << 0n) | // ACCOUNT_DISABLED
  (1n << 1n) | // ACCOUNT_IN_FLASHLOAN
  (1n << 4n) | // ACCOUNT_IN_RECEIVERSHIP
  (1n << 5n) | // ACCOUNT_IN_DELEVERAGE
  (1n << 6n) | // ACCOUNT_FROZEN
  (1n << 7n) | // ACCOUNT_IN_ORDER_EXECUTION
  (1n << 8n) | // ACCOUNT_IN_REBALANCE
  (1n << 9n); //  ACCOUNT_IN_RISK_ADMIN_LIQUIDATION

/** Bank.flags bits (type-crate constants.rs). */
export const BANK_TOKENLESS_REPAYMENTS = 1n << 5n;
export const BANK_PREMIUM_ACTIVE = 1n << 13n;
export const BANK_STAKED_ORACLE_USES_ONRAMP = 1n << 10n;

/** BankConfig.asset_tag values the standard deposit / repay instructions accept (DEFAULT, SOL, STAKED). Kamino, Drift,
 *  Solend and Jupiter Lend banks (3..6) need their own instructions: not built here. */
export const STANDARD_ASSET_TAGS = new Set([0, 1, 2]);
/** BankOperationalState: Paused 0, Operational 1, ReduceOnly 2, KilledByBankruptcy 3, Uninitialized 4,
 *  ReduceOnlyWithBorrowingPower 5, CircuitBroken 6. */
export const BANK_OPERATIONAL = 1;

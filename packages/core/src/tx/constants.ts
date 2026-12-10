// Program ids and fixed accounts of the one transaction this app builds (see guard.ts for the full rule set).
export const PERPS_PROGRAM_ID = "PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu";
export const JLP_POOL = "5BUwFW4nRbftYTDMbgxykoFWqWHPzahFSNAaaaJtVKsq";
export const EVENT_AUTHORITY = "37hJBDnntwqhGbK7L6M1bLyvccj4u55CCUiLPdYkiqBN";
export const COMPUTE_BUDGET_PROGRAM_ID = "ComputeBudget111111111111111111111111111111";
export const SYSTEM_PROGRAM_ID = "11111111111111111111111111111111";
export const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const ASSOCIATED_TOKEN_PROGRAM_ID = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const WSOL_MINT = "So11111111111111111111111111111111111111112";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";

export const ALLOWED_PROGRAMS = new Set([
  COMPUTE_BUDGET_PROGRAM_ID,
  SYSTEM_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  PERPS_PROGRAM_ID,
]);

/** sha256("global:create_increase_position_market_request")[0..8] */
export const CREATE_INCREASE_MARKET_REQUEST_DISC = Uint8Array.from([0xb8, 0x55, 0xc7, 0x18, 0x69, 0xab, 0x9c, 0x38]);

/** Limits enforced by the guard (fee-bomb protection). */
export const MAX_CU_LIMIT = 400_000;
export const MAX_CU_PRICE_MICROLAMPORTS = 2_000_000n;
export const DEFAULT_CU_LIMIT = 200_000;
export const DEFAULT_CU_PRICE_MICROLAMPORTS = 100_000;
/** priceSlippage band around the mark used by the builder (fixtures used about +-10%). */
export const SLIPPAGE_FRACTION = 0.1;
/** Lamports the owner must keep free: request + request-ATA rent (3,723,640, refunded at fill) + fees + margin. */
export const SOL_RESERVE_LAMPORTS = 6_000_000n;

// ---- Reduce (part of a position): createDecreasePositionMarketRequest (docs/jupiter-partial-close.md) ---------------
/** sha256("global:create_decrease_position_market_request")[0..8] */
export const CREATE_DECREASE_MARKET_REQUEST_DISC = Uint8Array.from([0x4a, 0xc6, 0xc3, 0x56, 0xc1, 0x63, 0x01, 0x4f]);
/** Price bound for a reduce, as a fraction of the mark (long: min price, short: max price). Default and allowed options. */
export const REDUCE_SLIPPAGE_DEFAULT = 0.01;
export const REDUCE_SLIPPAGE_OPTIONS = [0.005, 0.01, 0.02, 0.03] as const;
export const REDUCE_SLIPPAGE_MAX = 0.03;
/** Largest share of the position one reduce may close (closing everything is Jupiter's own close). */
export const REDUCE_MAX_FRACTION = 0.9;
/** Smallest size a reduce may close, USD x1e6 (below this the fee rounding dominates). */
export const MIN_REDUCE_USD = 1_000_000n;
/** Lamports the owner must hold: request + request-ATA rent (refunded at close) + a new receiving ATA + fees. */
export const REDUCE_SOL_RESERVE_LAMPORTS = 9_000_000n;

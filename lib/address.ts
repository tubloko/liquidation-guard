// Wallet addresses the app accepts: Solana (base58, 32 bytes) and EVM (0x + 40 hex, the Hyperliquid account).
// Pure and dependency-free (no @solana/web3.js), so the watchlist, metrics and alert code can share it.
// EVM addresses are case-insensitive (the mixed-case form is only a checksum): the app keeps them lowercase, so one
// wallet is one key in the watchlist, the URL, the alert store and the metrics hash.

export type Chain = "solana" | "evm";

export const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
/** Either kind, as stored (EVM lowercase). */
export const WALLET_ADDRESS = /^([1-9A-HJ-NP-Za-km-z]{32,44}|0x[0-9a-f]{40})$/;

export const isEvmAddress = (s: string): boolean => EVM_ADDRESS.test(s);
/** Cheap shape check (base58 alphabet and length); packages/core/src/jupiter/pdas.ts isValidAddress also checks the 32 bytes. */
export const looksLikeSolana = (s: string): boolean => SOLANA_ADDRESS.test(s);

/** Trimmed; an EVM address lowercased. Anything else is returned trimmed and unchanged. */
export function normalizeAddress(s: string): string {
  const t = s.trim();
  return EVM_ADDRESS.test(t) ? t.toLowerCase() : t;
}

export function chainOf(address: string): Chain | null {
  if (EVM_ADDRESS.test(address)) return "evm";
  if (SOLANA_ADDRESS.test(address)) return "solana";
  return null;
}

/** Solana-only venues (Jupiter Perps, Phoenix, GMTrade, lending) read only these. */
export const solanaOnly = (list: readonly string[]): string[] => list.filter((a) => chainOf(a) === "solana");
/** Hyperliquid reads only these. */
export const evmOnly = (list: readonly string[]): string[] => list.filter((a) => chainOf(a) === "evm");

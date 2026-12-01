// Multi-wallet view model shared by the watchlist UI and the cockpit. Pure types: no I/O.
/**
 * What the user can do with a wallet right now:
 *  - active:   the account currently exposed by a connected extension. Can sign now.
 *  - verified: proven once with a free signMessage and remembered as "yours"; the extension must switch to it to sign.
 *  - watch:    a pasted address. Read-only until its owner connects.
 */
export type WalletAccess = "active" | "verified" | "watch";

/** Per-wallet fetch state (each wallet loads and fails independently; rows appear as they arrive). */
export type WalletLoad = "queued" | "loading" | "ready" | "stale" | "error";

export interface WatchedWallet {
  address: string;
  /** Optional user label; the short address is shown when empty. */
  label?: string;
  /** One of WALLET_COLORS (a token name resolved in CSS), assigned on add, user-changeable. */
  color: string;
  /** Optional user group ("Main", "Bots", ...): groups collapse in the list. */
  group?: string;
  addedAt: number;
}

/** What a position row / chip needs to know about its wallet. */
export interface WalletTag {
  address: string;
  label?: string;
  color: string;
  access: WalletAccess;
  /** Extension that holds the wallet when access is active/verified, e.g. "Phantom". */
  via?: string;
}

/** Per-wallet summary for the list and the group headers (numbers come from the cockpit's own totals). */
export interface WalletSummary {
  load: WalletLoad;
  error?: string;
  positions?: number;
  sizeUsd?: number;
  /** Closest distance to liquidation among its positions (fraction), null when none. */
  closest?: number | null;
  burnPerHourUsd?: number | null;
  updatedAt?: number;
}

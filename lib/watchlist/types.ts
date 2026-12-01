// Multi-wallet view model shared by the watchlist UI and the cockpit. Pure types: no I/O.
/**
 * What the user can do with a wallet right now:
 *  - active: the account currently exposed by the connected extension. Can sign now.
 *  - mine:   an account this browser has seen connected through the wallet adapter at least once (remembered in
 *            localStorage, lib/watchlist/access.ts). No signMessage: the proof is the connection itself. The
 *            extension must switch to it before anything can be signed.
 *  - watch:  a pasted address. Read-only until its owner connects.
 */
export type WalletAccess = "active" | "mine" | "watch";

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
  /** Extension that holds the wallet when access is active/mine, e.g. "Phantom". */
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
  /** Positions whose risk is unknown (never counted as safe). */
  unknown?: number;
  burnPerHourUsd?: number | null;
  updatedAt?: number;
  /** Venue still loading while the other one already answered (rows are shown), e.g. "Phoenix". */
  pending?: string;
}

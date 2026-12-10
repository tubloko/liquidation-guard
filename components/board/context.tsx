"use client";
// What the cards on the board read. The cockpit (components/cockpit/Cockpit.tsx) loads the data and provides this
// value; the dev-only story (components/board/BoardStory.tsx) provides the same shape from synthetic rows. Cards
// never fetch wallet data themselves; market-wide data (maps, lending levels) is polled by the card that shows it.
import { createContext, useContext, type ReactNode } from "react";
import type { CockpitRow, Totals } from "@/lib/multi/merge";
import type { VenueCard } from "@/lib/multi/venueState";
import type { WhatIfPosition } from "@kroklabs/core/risk-core/whatIf";
import type { MarketMap } from "@kroklabs/core/map/schema";
import type { Marks } from "@/lib/jupiter/prices";
import type { WalletSummary, WalletTag } from "@/lib/watchlist/types";
import type { RiskLevel } from "@/components/ui/risk";
import type { CardId } from "@/lib/layout/presets";
import type { LendingCardState, LendingRow } from "@/lib/lending/rows";
import type { DeRiskProps } from "@/components/cockpit/DeRiskLine";

export interface BoardData {
  /** Selected wallet, or null for all watched wallets. */
  only: string | null;
  addresses: string[];
  tags: Record<string, WalletTag>;
  summaries: Record<string, WalletSummary>;
  /** Rows of the wallets on screen, closest to liquidation first. */
  rows: CockpitRow[];
  totals: Totals;
  /** Fail-closed headline level over perps AND lending (Unknown when any row is unknown and nothing known is at risk). */
  closestLevel?: RiskLevel;
  /** Set when a lending position is closer to liquidation (by SOL distance) than every perps position. */
  closestLending?: LendingRow | null;
  /** Per-wallet lending positions of the wallets on screen (lib/lending/*), closest first. */
  lending: {
    rows: LendingRow[];
    state: LendingCardState;
    /** Nothing arrived yet for the wallets on screen. */
    loading: boolean;
    /** Accounts with collateral and no debt (not listed). */
    depositOnly: number;
    /** RPC calls of the last refresh (account reads, discovery scans) and for how many wallets. */
    calls: { gma: number; gpa: number; tok: number; wallets: number; at?: number };
    retryAll: () => void;
  };
  /** Nothing arrived yet for the wallets on screen. */
  loadingFirst: boolean;
  venues: { jupiter: VenueCard; phoenix: VenueCard; gmtrade: VenueCard; hyperliquid: VenueCard };
  whatIf: WhatIfPosition[];
  whatIfTags: Record<string, WalletTag>;
  /** Market maps fresh enough to compare with the live mark (SOL is always requested). */
  maps: Partial<Record<string, MarketMap>>;
  mapsError?: string;
  marks: Marks;
  marksError?: string;
  /** What the rows may be missing because a venue could not be read for some wallet (fail closed), or null. */
  incomplete: string | null;
  /** Position to highlight in the positions tables (the one an alert link pointed at), or null. */
  highlight?: string | null;
  /** A wallet adapter account is connected (signing is possible for wallets it owns). */
  connected: boolean;
  /** Wallet whose alert settings are open in the Wallet groups card. */
  alertsFor: string | null;
  /** Open (or close, with null) a wallet's alert settings; scrolls to them. */
  openAlerts: (address: string | null) => void;
  waitlistEnabled: boolean;
  select: (address: string | "all") => void;
  addCollateral: (id: string) => void;
  /** Opens the Jupiter sheet on its Reduce tab (close part of the size). */
  reduce?: (id: string) => void;
  canAdd: (r: { id: string }) => boolean;
  /** Open the Kamino / marginfi repay / add-collateral sheet for a borrow row (rowId); absent where acting is not possible. */
  lendingAction?: (rowId: string) => void;
  /** The borrow row can be acted on here (Kamino obligations, marginfi main-group accounts). */
  canActLending?: (r: LendingRow) => boolean;
  /** De-risk lines under the rows closer than the target, the device's target and how an option opens its sheet. */
  derisk?: DeRiskProps;
  /** Bell on a position row: opens the alert settings of that position's wallet. */
  onRowAlert?: (id: string) => void;
  retry: (address: string) => void;
  retryAll: () => void;
  /** Scroll a card into view (no-op when it is not on the board). */
  focusCard: (id: CardId) => void;
  /** Per-wallet controls that need the wallet adapter (connect / switch to sign / switch prompt). */
  walletControls?: (address: string) => { action?: ReactNode; notice?: ReactNode };
}

const Ctx = createContext<BoardData | null>(null);
export const BoardProvider = Ctx.Provider;
export function useBoard(): BoardData {
  const v = useContext(Ctx);
  if (!v) throw new Error("useBoard outside BoardProvider");
  return v;
}

// Card catalogue (SPEC §3): what every card says about itself in its header and info popover. Sizes and presets are
// data in lib/layout/presets.ts; the components are bound in components/card/registry.tsx.
import type { ReactNode } from "react";
import type { CardId, CardSize } from "@/lib/layout/presets";
import { ArrowDown, Bank, Bell, Clock, Gauge, Layers, Shield, Sliders, Wallet } from "@/components/ui/icons";

export interface CardMeta {
  title: string;
  /** Tag next to the title: only a real venue or market (Jupiter Perps, SOL), never a description of the card. */
  venue?: string;
  icon: ReactNode;
  /** How this card's numbers are made: shown in the header's info popover, which links to /method#<anchor>. */
  provenance?: string;
  anchor?: string;
}

export const CARD_META: Record<CardId, CardMeta> = {
  closest: { title: "Closest to liquidation", icon: <Gauge size={14} />, provenance: "Distance = how far the mark (perps) or SOL (lending) must move against the position.", anchor: "distance" },
  summary: { title: "Summary", icon: <Wallet size={14} />, provenance: "Positions refresh every 20 s, marks every 5 s, while this tab is visible.", anchor: "refresh" },
  whatif: { title: "What-if", icon: <Sliders size={14} />, provenance: "Each position is evaluated at its own venue's mark moved by the same %. Margin buffer = equity above the liquidation threshold. Nothing is fetched while you drag.", anchor: "what-if" },
  jup: { title: "Jupiter Perps", icon: <Layers size={14} />, provenance: "Liquidation price computed from the position and custody accounts (borrow fee projected to now).", anchor: "positions" },
  phx: { title: "Phoenix", icon: <Layers size={14} />, provenance: "Phoenix's own liquidation price from the trader state.", anchor: "positions" },
  gmt: { title: "GMTrade", icon: <Layers size={14} />, provenance: "Computed from the position and market accounts with GMX v2's public rules, at GMTrade's keeper prices. Not yet checked against GMTrade's own numbers: never shown as Safe. New positions appear within ~5 min.", anchor: "gmtrade" },
  hl: { title: "Hyperliquid", icon: <Layers size={14} />, provenance: "Hyperliquid's own liquidation price from its public API, on the mark price it liquidates on. Positions on a HIP-3 market you did not use before appear within ~5 min.", anchor: "hyperliquid" },
  map: { title: "Liquidation map", venue: "Jupiter Perps", icon: <Layers size={14} />, provenance: "Every open position decoded from chain. Aggregates only: no wallet or position addresses.", anchor: "map" },
  move: { title: "SOL move", venue: "Jupiter Perps", icon: <ArrowDown size={14} />, provenance: "Open interest liquidated by a 5% or 10% SOL move: the map snapshot against the live mark.", anchor: "map" },
  alerts: { title: "Alerts", icon: <Bell size={14} />, provenance: "Tab alerts are checked on every refresh (20 s) while this tab is open and in front; browsers pause hidden tabs. Telegram alerts are checked by a scheduled job.", anchor: "alerts" },
  wallets: { title: "Wallets", icon: <Wallet size={14} /> },
  lendlvl: { title: "Lending levels", venue: "SOL", icon: <Bank size={14} />, provenance: "Every borrower on Kamino, marginfi and Jupiter Lend decoded from chain with each protocol's own liquidation rule. Buckets only.", anchor: "lending" },
  borrow: { title: "Borrow positions", icon: <Bank size={14} />, provenance: "Each protocol's own liquidation rule on its own prices, decoded from chain; distance = the SOL move to that threshold. New positions appear within ~5 min (Retry lists them now). Kamino and marginfi rows: repay or add collateral, simulated before you sign.", anchor: "borrow" },
  pro: { title: "Pro alerts", icon: <Bell size={14} /> },
  collateral: { title: "Add collateral", venue: "Jupiter Perps", icon: <Shield size={14} />, provenance: "Checked, simulated and shown before your wallet opens; you sign it in your own wallet. Kamino and marginfi repay / add collateral: on their rows.", anchor: "add-collateral" },
  trust: { title: "How this is computed", icon: <Shield size={14} /> },
  liqhist: {
    title: "Liquidation history",
    icon: <Clock size={14} />,
    provenance:
      "Last 90 days, read in this browser. Each Solana liquidation is decoded from the program's event or log. GMTrade comes from its indexer, Hyperliquid from its API. Jupiter Lend and Phoenix have no per-wallet history.",
    anchor: "liq-history",
  },
};

/** Props the board gives every card. `tools` is the customise seam (resize / hide / handle), unused in this step. */
export interface CardSlot {
  size: CardSize;
  index: number;
  tools?: ReactNode;
}

/** Shell props of a card on the board. */
export const frame = (id: CardId, slot: CardSlot) => ({ id, ...CARD_META[id], size: slot.size, index: slot.index, tools: slot.tools });

// Card catalogue (SPEC §3): what every card says about itself in its header and footer. Sizes and presets are
// data in lib/layout/presets.ts; the components are bound in components/card/registry.tsx.
import type { ReactNode } from "react";
import type { CardId, CardSize } from "@/lib/layout/presets";
import { ArrowDown, Bank, Bell, Gauge, Layers, Shield, Sliders, Wallet } from "@/components/ui/icons";

export interface CardMeta {
  title: string;
  /** Default venue / scope tag (a card may replace it with live text, e.g. the selected market). */
  venue: string;
  icon: ReactNode;
  /** Footer trust line: how this card's numbers are made. */
  provenance: string;
}

export const CARD_META: Record<CardId, CardMeta> = {
  closest: { title: "Closest to liquidation", venue: "all venues", icon: <Gauge size={14} />, provenance: "Distance = how far the mark (perps) or SOL (lending) must move against the position." },
  summary: { title: "Wallet summary", venue: "perps + lending", icon: <Wallet size={14} />, provenance: "Positions refresh every 20 s, marks every 5 s, while this tab is visible." },
  whatif: { title: "What if the price moves?", venue: "what-if", icon: <Sliders size={14} />, provenance: "Nothing is fetched while you drag. Each position is evaluated at its own venue's mark moved by the same %." },
  jup: { title: "Positions", venue: "Jupiter Perps", icon: <Layers size={14} />, provenance: "Liquidation price computed from the position and custody accounts (borrow fee projected to now)." },
  phx: { title: "Positions", venue: "Phoenix", icon: <Layers size={14} />, provenance: "Phoenix's own liquidation price from the trader state." },
  map: { title: "Liquidation map", venue: "Jupiter Perps", icon: <Layers size={14} />, provenance: "Every open position decoded from chain. Aggregates only: no wallet or position addresses." },
  move5: { title: "5% move", venue: "SOL", icon: <ArrowDown size={14} />, provenance: "Real open interest in the map snapshot, against the live mark." },
  move10: { title: "10% move", venue: "SOL", icon: <ArrowDown size={14} />, provenance: "Real open interest in the map snapshot, against the live mark." },
  alerts: { title: "Alerts", venue: "in-tab · Telegram", icon: <Bell size={14} />, provenance: "In-tab alerts are checked on every refresh while this tab is open." },
  wallets: { title: "Wallet groups", venue: "watchlist", icon: <Wallet size={14} />, provenance: "The list is kept only in this browser." },
  lendlvl: { title: "Lending levels", venue: "SOL · Kamino · marginfi · Jupiter Lend", icon: <Bank size={14} />, provenance: "Every borrower decoded from chain with each protocol's own liquidation rule. Buckets only." },
  borrow: { title: "Borrow positions", venue: "Kamino · marginfi · Jupiter Lend", icon: <Bank size={14} />, provenance: "Each protocol's own liquidation rule on its own prices, decoded from chain; distance = the SOL move to that threshold." },
  pro: { title: "Pro alerts", venue: "coming soon", icon: <Bell size={14} />, provenance: "No payment asked. A contact is stored only with your consent." },
  collateral: { title: "Add collateral", venue: "Jupiter Perps", icon: <Shield size={14} />, provenance: "The only transaction this app can build. You sign it in your own wallet." },
  trust: { title: "How this is computed", venue: "trust", icon: <Shield size={14} />, provenance: "MIT licence." },
};

/** Props the board gives every card. `tools` is the customise seam (resize / hide / handle), unused in this step. */
export interface CardSlot {
  size: CardSize;
  index: number;
  tools?: ReactNode;
}

/** Shell props of a card on the board. */
export const frame = (id: CardId, slot: CardSlot) => ({ id, ...CARD_META[id], size: slot.size, index: slot.index, tools: slot.tools });

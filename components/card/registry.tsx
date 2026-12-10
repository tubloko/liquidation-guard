"use client";
// Card registry: id -> what the card says about itself (meta), the sizes it allows and the component that renders
// it. The board renders whatever ids a layout lists, in that order; an id that is not here cannot reach the board
// (lib/layout/store.ts drops unknown ids on read).
import type { ComponentType } from "react";
import { CARD_IDS, CARD_SIZES, type CardId, type CardSize } from "@/lib/layout/presets";
import { CARD_META, frame, type CardMeta, type CardSlot } from "./meta";
import ClosestCard from "@/components/cards/ClosestCard";
import SummaryCard from "@/components/cards/SummaryCard";
import WhatIfCard from "@/components/cards/WhatIfCard";
import { GmtradePositionsCard, HyperliquidPositionsCard, JupiterPositionsCard, PhoenixPositionsCard } from "@/components/cards/PositionsCard";
import { MapCard, MoveCard } from "@/components/cards/MapCards";
import AlertsCard from "@/components/cards/AlertsCard";
import WalletsCard from "@/components/cards/WalletsCard";
import { BorrowPositionsCard, LendingLevelsCard } from "@/components/cards/LendingCards";
import { CollateralCard, ProAlertsCard, TrustCard } from "@/components/cards/MiscCards";
import { lazy, Suspense } from "react";
import Card from "@/components/card/Card";

// Opt-in card: its own chunk, loaded only when it is on the board; the card shell (loading state) holds its place.
const LiqHistoryLazy = lazy(() => import("@/components/cards/LiqHistoryCard").then((m) => ({ default: m.LiqHistoryCard })));
function LiqHistoryCard(slot: CardSlot) {
  return (
    <Suspense fallback={<Card {...frame("liqhist", slot)} state="loading" />}>
      <LiqHistoryLazy {...slot} />
    </Suspense>
  );
}

const COMPONENTS: Record<CardId, ComponentType<CardSlot>> = {
  closest: ClosestCard,
  summary: SummaryCard,
  whatif: WhatIfCard,
  jup: JupiterPositionsCard,
  phx: PhoenixPositionsCard,
  gmt: GmtradePositionsCard,
  hl: HyperliquidPositionsCard,
  map: MapCard,
  move: MoveCard,
  alerts: AlertsCard,
  wallets: WalletsCard,
  lendlvl: LendingLevelsCard,
  borrow: BorrowPositionsCard,
  pro: ProAlertsCard,
  collateral: CollateralCard,
  trust: TrustCard,
  liqhist: LiqHistoryCard,
};

export interface CardEntry extends CardMeta {
  id: CardId;
  sizes: readonly CardSize[];
  Component: ComponentType<CardSlot>;
}

export const REGISTRY = Object.fromEntries(CARD_IDS.map((id) => [id, { id, ...CARD_META[id], sizes: CARD_SIZES[id], Component: COMPONENTS[id] }])) as Record<CardId, CardEntry>;

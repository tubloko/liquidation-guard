// Board presets (SPEC §4): ordered lists of card ids plus size overrides. Data, not layouts.
// Pure (no React): the layout store validates against this file; components/card/registry.tsx adds the rendering.
export const CARD_IDS = ["closest", "summary", "whatif", "jup", "phx", "gmt", "hl", "map", "move", "alerts", "wallets", "lendlvl", "borrow", "pro", "collateral", "trust", "liqhist"] as const;
export type CardId = (typeof CARD_IDS)[number];
export type CardSize = "s" | "m" | "l";

/** Sizes each card allows, default first (SPEC §3). S = 3/12 columns, M = 6/12, L = 12/12. */
export const CARD_SIZES: Record<CardId, readonly CardSize[]> = {
  closest: ["m", "l"],
  summary: ["m", "l", "s"],
  whatif: ["l", "m"],
  jup: ["l", "m"],
  phx: ["m", "l"],
  gmt: ["m", "l"],
  hl: ["l", "m"],
  map: ["m", "l"],
  move: ["s", "m"],
  alerts: ["m", "s"],
  wallets: ["m", "s"],
  lendlvl: ["m", "l"],
  borrow: ["m", "l"],
  pro: ["m", "s"],
  collateral: ["s", "m"],
  trust: ["s", "m"],
  liqhist: ["m", "l"],
};

export const PRESET_IDS = ["perps", "borrower", "all"] as const;
export type PresetId = (typeof PRESET_IDS)[number];
export const DEFAULT_PRESET: PresetId = "perps";

export interface BoardLayout {
  /** Visible cards in board order. A known card that is not listed is hidden. */
  order: CardId[];
  /** Size overrides; a card without one uses its default (first allowed) size. */
  sizes: Partial<Record<CardId, CardSize>>;
}

export const PRESETS: Record<PresetId, { label: string; hint: string } & BoardLayout> = {
  perps: {
    label: "Perps trader",
    hint: "Liquidation prices, what-if and the market map first.",
    // No Add collateral card here (owner decision 2026-12-08): the action is on each Jupiter row and in Closest.
    order: ["closest", "summary", "whatif", "jup", "phx", "gmt", "hl", "map", "move", "alerts", "trust", "wallets"],
    sizes: {},
  },
  borrower: {
    label: "Borrower",
    hint: "Lending levels and the debt that unwinds before yours.",
    // "collateral" is not in the spec's Borrower list: it is the only way from this board to every perps
    // position's Add collateral action (no positions tables here), so no position becomes unreachable.
    order: ["closest", "lendlvl", "borrow", "move", "alerts", "map", "wallets", "collateral", "pro", "trust"],
    sizes: { borrow: "l", pro: "s" },
  },
  all: {
    label: "Everything",
    hint: "All cards on one board.",
    order: ["closest", "summary", "whatif", "jup", "phx", "gmt", "hl", "map", "move", "alerts", "lendlvl", "borrow", "liqhist", "wallets", "pro", "collateral", "trust"],
    sizes: {},
  },
};

/**
 * Phones (board width up to 640 px) start with fewer cards: a full board is many screens tall there (SPEC R8).
 * The rest are one tap away in the "More cards" list under the board. Applies to the preset defaults only; a layout
 * the user arranged is shown as arranged.
 */
export const PHONE_CARDS: Record<PresetId, readonly CardId[]> = {
  perps: ["closest", "summary", "whatif", "jup", "phx", "gmt", "hl", "alerts", "wallets"],
  borrower: ["closest", "lendlvl", "borrow", "alerts", "wallets", "collateral"],
  all: ["closest", "summary", "whatif", "jup", "phx", "hl", "lendlvl", "alerts", "wallets"],
};

/**
 * Opt-in cards: on no preset's default board except Everything. When the layout does not list one, it waits in the
 * "More cards" list under the board (desktop and phone) and is dealt from there or by a link (`?card=liquidations`).
 */
export const OPTIONAL_CARDS: readonly CardId[] = ["liqhist"];
/** `?card=<name>` values that deal an opt-in card. */
export const CARD_LINKS: Record<string, CardId> = { liquidations: "liqhist" };

/** Split a layout for a phone: `visible` keeps the board order; `more` are the cards left for the list. */
export function phoneSplit(layout: BoardLayout, preset: PresetId, revealed: ReadonlySet<CardId> = new Set()): { visible: BoardLayout; more: CardId[] } {
  const keep = (id: CardId) => PHONE_CARDS[preset].includes(id) || revealed.has(id);
  return { visible: { order: layout.order.filter(keep), sizes: layout.sizes }, more: layout.order.filter((id) => !keep(id)) };
}

export const isCardId = (x: unknown): x is CardId => typeof x === "string" && (CARD_IDS as readonly string[]).includes(x);
export const isPresetId = (x: unknown): x is PresetId => typeof x === "string" && (PRESET_IDS as readonly string[]).includes(x);
export const defaultSize = (id: CardId): CardSize => CARD_SIZES[id][0];
export const sizeOf = (layout: BoardLayout, id: CardId): CardSize => layout.sizes[id] ?? defaultSize(id);
export const presetLayout = (p: PresetId): BoardLayout => ({ order: [...PRESETS[p].order], sizes: { ...PRESETS[p].sizes } });

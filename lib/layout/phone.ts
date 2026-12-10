// Phone view of /w/<wallet> (2026-12-09, owner: "still heavy on a phone"). The scenario: a Telegram alert arrives,
// the user taps the link and must understand the position and act within ~10 s. Phones get one position on top
// (the closest to liquidation, or the one the alert named), one action, and a compact list of the others; the board
// is one tap away ("Full view", remembered per device). Pure: the selection rules and the stored choice; the view is
// components/phone/PhoneView.tsx, the switch is in components/cockpit/Cockpit.tsx.
import type { CockpitRow } from "../multi/merge";
import type { LendingRow } from "../lending/rows";
import type { RiskState, Side } from "@kroklabs/core/risk-core/types";
import type { LiqCost } from "@kroklabs/core/risk-core/liqCost";
import type { WalletAccess } from "../watchlist/types";
import { positionPair, PROTOCOL_NAME } from "../lending/labels";

/** Phone: a narrow window, or a touch screen of phone height (a phone held sideways). Tablets keep the board. */
export const PHONE_VIEW_QUERY = "(max-width: 640px), (pointer: coarse) and (max-height: 500px)";

/** localStorage key of the per-device choice. Nothing leaves the browser. */
export const VIEW_KEY = "lg:view:v1";
export type ViewChoice = "phone" | "full";
/** Stored as JSON ("\"full\""); anything else, missing or malformed, is the default phone view. */
export function parseView(raw: string | null): ViewChoice {
  if (!raw) return "phone";
  try {
    return JSON.parse(raw) === "full" ? "full" : "phone";
  } catch {
    return "phone";
  }
}

const VENUE_NAME = { jupiter: "Jupiter Perps", phoenix: "Phoenix", gmtrade: "GMTrade", hyperliquid: "Hyperliquid" } as const;

/** One position as the phone view shows it, perps or borrow. */
export interface PhoneItem {
  /** Row id: CockpitRow.id or LendingRow.rowId (`<owner>|<position id>`). */
  id: string;
  kind: "perps" | "lending";
  /** "Jupiter Perps", "Phoenix", "GMTrade", "Kamino", "marginfi", "Jupiter Lend". */
  venue: string;
  /** "SOL" (perps) or "JitoSOL / USDC" (borrow). */
  market: string;
  /** Perps only. */
  side?: Side;
  /** Borrow only: the protocol market ("Main market"). */
  place?: string;
  /** Perps: mark move to liquidation. Borrow: SOL move, or the health buffer when SOL does not trigger it. */
  distance: number | null;
  metric: "mark" | "sol" | "buffer";
  /** Perps: liquidation price. Borrow: the SOL price that liquidates it. */
  liqPrice: number | null;
  /** Perps: current mark. Borrow: the SOL price the legs were valued at. */
  mark: number | null;
  state: RiskState;
  /** Borrow only: what moves it to the threshold. */
  trigger?: LendingRow["trigger"];
  /** Which sheet acts on it here: add collateral (Jupiter), add margin (Hyperliquid), repay or add (Kamino, marginfi), or none. */
  action: "add" | "margin" | "lend" | null;
  access?: WalletAccess;
  /** What a liquidation would cost at the liquidation price (packages/core/src/risk-core/liqCost.ts). */
  liqCost?: LiqCost | null;
  /** Venue page where the position is managed (Hyperliquid), shown when there is no action here. */
  link?: string;
}

export function perpsItem(r: CockpitRow, canAdd: (r: CockpitRow) => boolean): PhoneItem {
  return {
    id: r.id,
    kind: "perps",
    venue: VENUE_NAME[r.venue],
    market: r.market,
    side: r.side,
    distance: r.distance,
    metric: "mark",
    liqPrice: r.liquidationPrice,
    mark: r.markPrice,
    state: r.state,
    action: r.venue === "jupiter" && canAdd(r) ? "add" : r.venue === "hyperliquid" && canAdd(r) ? "margin" : null,
    access: r.wallet?.access,
    liqCost: r.liqCost ?? null,
    ...(r.venueLink ? { link: r.venueLink } : null),
  };
}

export function lendingItem(r: LendingRow, canAct: (r: LendingRow) => boolean): PhoneItem {
  const sol = r.distance !== null;
  return {
    id: r.rowId,
    kind: "lending",
    venue: PROTOCOL_NAME[r.protocol],
    market: positionPair(r),
    place: r.market,
    // The same binding metric as the cockpit headline (lendingRisk), kept for unknown rows too (shown, never Safe).
    distance: sol ? r.distance : r.buffer,
    metric: sol ? "sol" : "buffer",
    liqPrice: r.liqPrice,
    mark: r.solPrice,
    state: r.state,
    trigger: r.trigger,
    action: canAct(r) ? "lend" : null,
    liqCost: r.liqCost ?? null,
    access: r.wallet?.access,
  };
}

/** Closest first: known risk by distance (liquidated first), then unknown rows (fail closed: never ranked as safe). */
export const byPhoneRisk = (a: PhoneItem, b: PhoneItem) => rank(a) - rank(b);
const rank = (i: PhoneItem) => (i.state === "unknown" ? 1e9 + (i.distance ?? 1e9) : i.distance ?? 1e9);

export function phoneItems(rows: CockpitRow[], lending: LendingRow[], canAdd: (r: CockpitRow) => boolean, canAct: (r: LendingRow) => boolean): PhoneItem[] {
  return [...rows.map((r) => perpsItem(r, canAdd)), ...lending.map((r) => lendingItem(r, canAct))].sort(byPhoneRisk);
}

export interface PhoneFocus {
  top: PhoneItem | null;
  rest: PhoneItem[];
  /** The top position is the one the alert link named. */
  fromAlert: boolean;
}

/**
 * Which position is on top: the one the user tapped, else the one the alert named, else the closest. A tapped or
 * alerted position that is no longer open falls back to the next rule.
 */
export function phoneFocus(items: PhoneItem[], picked: string | null, alertId: string | null): PhoneFocus {
  const find = (id: string | null) => (id ? items.find((i) => i.id === id) : undefined);
  const top = find(picked) ?? find(alertId) ?? items[0] ?? null;
  return { top, rest: top ? items.filter((i) => i !== top) : items, fromAlert: !!top && !!alertId && top.id === alertId };
}

/** The one-line state of the phone view. Fail closed: no rows and a failed read is an error, never "No positions". */
export function phoneState(p: { items: number; loadingFirst: boolean; lendLoading: boolean; incomplete: string | null; alertPending: boolean }): "loading" | "error" | "empty" | "ready" {
  if (p.alertPending) return "loading";
  if (p.items) return "ready";
  if (p.loadingFirst) return "loading";
  if (p.incomplete) return "error";
  if (p.lendLoading) return "loading";
  return "empty";
}

export type PhoneAction =
  /** Opens the sheet: the action name for the owner, "Preview" for anyone else (the sheet decides who signs). */
  | { kind: "sheet"; label: string; preview: boolean }
  /** A phone browser without a wallet: open this page in Phantom / Solflare; the sheet stays reachable as a preview. */
  | { kind: "wallet"; label: "Open in wallet"; secondary: { kind: "sheet"; label: "Preview"; preview: true } };

/** The primary action of the top position, or null when nothing can be done here (Phoenix, GMTrade, Jupiter Lend). */
export function primaryAction(item: PhoneItem | null, noWallet: boolean): PhoneAction | null {
  if (!item?.action) return null;
  // The "open in wallet" links are Solana wallets' browsers; a Hyperliquid position gets its sheet (Preview without a wallet).
  if (noWallet && item.action !== "margin") return { kind: "wallet", label: "Open in wallet", secondary: { kind: "sheet", label: "Preview", preview: true } };
  const owner = item.access === "active" || item.access === "mine";
  if (!owner) return { kind: "sheet", label: "Preview", preview: true };
  return { kind: "sheet", label: item.action === "add" ? "Add collateral" : item.action === "margin" ? "Add margin" : "Repay or add", preview: false };
}

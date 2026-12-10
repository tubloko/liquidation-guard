// Ask Krok in the browser: the page context the panel reads (the wallet on screen and its Kamino positions, the page),
// the "open with this question" event the card entry points send, and whether Ask is on (the header entry mounts only
// when the server says so; card entry points render only then). Tiny on purpose: it ships with the pages.
import { useSyncExternalStore } from "react";

export interface AskPosition {
  /** The board's row id ("<owner>|kamino:<obligation>"): the row to highlight. */
  rowId: string;
  /** Kamino obligation account (sent only with consent). */
  account: string;
  /** Token pair, "JitoSOL / USDC". */
  pair: string;
}
export interface AskContext {
  page: "w" | "map" | "other";
  /** The Solana wallet on screen (sent only with consent). */
  wallet: string | null;
  kamino: AskPosition[];
}
export interface AskOpen {
  question?: string;
  /** The position the question is about: listed first (K1) and highlighted. */
  rowId?: string;
}

const EMPTY: AskContext = { page: "other", wallet: null, kamino: [] };
let ctx: AskContext = EMPTY;
let available = false;
const subs = new Set<() => void>();
const notify = () => subs.forEach((f) => f());
const subscribe = (f: () => void) => (subs.add(f), () => void subs.delete(f));

export function publishAskContext(c: AskContext | null) {
  const next = c ?? EMPTY;
  if (next.page === ctx.page && next.wallet === ctx.wallet && next.kamino.map((k) => k.rowId).join() === ctx.kamino.map((k) => k.rowId).join()) return;
  ctx = next;
  notify();
}
export const useAskContext = () => useSyncExternalStore(subscribe, () => ctx, () => EMPTY);

export function setAskAvailable(on: boolean) {
  if (available === on) return;
  available = on;
  notify();
}
/** True once the header's Ask entry is mounted (the server rendered it: Ask is on). */
export const useAskAvailable = () => useSyncExternalStore(subscribe, () => available, () => false);

export const ASK_OPEN_EVENT = "lg:ask-open";
export const openAsk = (d: AskOpen = {}) => window.dispatchEvent(new CustomEvent<AskOpen>(ASK_OPEN_EVENT, { detail: d }));

/** An answer's action button (AskActions) asks the cockpit to open its own sheet for a row; nothing else happens. */
export const ASK_ACT_EVENT = "lg:ask-act";
export interface AskActOpen {
  /** "<wallet>|<venue position id>" */
  rowId: string;
  act: "repay" | "add";
}
export const openAskAction = (d: AskActOpen) => window.dispatchEvent(new CustomEvent<AskActOpen>(ASK_ACT_EVENT, { detail: d }));

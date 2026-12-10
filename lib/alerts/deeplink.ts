// Alert -> action. A Telegram "below" alert carries a link back to the site:
//   <site>/w/<wallet>?pos=<positionId>[&act=add]
// The wallet cockpit scrolls to that position, highlights it and offers the add-collateral (Jupiter), repay / add
// collateral (Kamino, marginfi) or add-margin (Hyperliquid) sheet behind a button.
// Nothing is opened, built, simulated or signed from the link itself: `act` is only a hint for which button to show,
// and the sheet opens on a user click like everywhere else. Query strings never reach analytics
// (components/SiteAnalytics.tsx drops them). Pure: used by the worker (lib/alerts/telegram.ts) and by the page.
// The site origin comes from lib/site.mjs (NEXT_PUBLIC_SITE_URL, else the legacy Vercel host).
import { LEGACY_SITE, siteOrigin } from "@/lib/site.mjs";

/** Fallback origin when the worker is given no valid site URL (the legacy production host). */
export const DEFAULT_SITE = LEGACY_SITE;
export { siteOrigin };

/** Position ids as the venues produce them: "jup:<position account>", "phx:<subaccount>:<symbol>", "gmt:<GMTrade
 *  position account>" (packages/core/src/gmtrade/wallet.ts), "hl:<market>" / "hl:<dex>:<market>" (lib/hyperliquid/rows.ts), or a borrow
 *  position "kamino:<obligation>" / "marginfi:<account>" / "jlend:<position account>" (packages/core/src/lending/wallet.ts). */
const POSITION_ID = /^((jup|gmt):[1-9A-HJ-NP-Za-km-z]{32,44}|phx:\d{1,4}:[A-Za-z0-9_-]{1,24}|hl:([a-z0-9]{1,12}:)?[A-Za-z0-9]{1,24}|(kamino|marginfi|jlend):[1-9A-HJ-NP-Za-km-z]{32,44})$/;
/** A Solana wallet, or a Hyperliquid (EVM) account in the app's lowercase form. */
const WALLET = /^([1-9A-HJ-NP-Za-km-z]{32,44}|0x[0-9a-f]{40})$/;
export const isPositionId = (s: unknown): s is string => typeof s === "string" && POSITION_ID.test(s);
const actionable = (pos: string) => pos.startsWith("jup:") || pos.startsWith("kamino:") || pos.startsWith("marginfi:") || pos.startsWith("hl:");

/**
 * Link for an alert about `positionId` of `wallet`, or null when either is not a well-formed id (the message is then
 * sent without a link rather than with a broken one). `act=add` only for the positions the app can act on: Jupiter
 * Perps (add collateral), Kamino obligations and marginfi accounts (repay or add collateral), Hyperliquid (add margin).
 */
export function alertLink(site: string | undefined | null, wallet: string, positionId: string): string | null {
  if (!WALLET.test(wallet) || !isPositionId(positionId)) return null;
  const q = new URLSearchParams({ pos: positionId });
  if (actionable(positionId)) q.set("act", "add");
  return `${siteOrigin(site)}/w/${wallet}?${q.toString()}`;
}

export interface AlertParams {
  /** Venue position id to highlight, or null when absent or malformed. */
  pos: string | null;
  /** The link suggested the add-collateral preview (a hint for a button; never an automatic action). */
  add: boolean;
  /** It came from an Ask Krok answer's button (`src=ask`, or the in-page event): the banner says so. */
  via?: "ask";
}

/** Parse `?pos=&act=` from a location search string. Anything malformed is ignored. */
export function parseAlertParams(search: string): AlertParams {
  let q: URLSearchParams;
  try {
    q = new URLSearchParams(search);
  } catch {
    return { pos: null, add: false };
  }
  const pos = q.get("pos");
  if (!isPositionId(pos)) return { pos: null, add: false };
  // act=repay (an Ask Krok answer's button off the wallet page) offers the same sheet: Kamino / marginfi repay or add.
  const act = q.get("act");
  const add = (act === "add" || (act === "repay" && /^(kamino|marginfi):/.test(pos))) && actionable(pos);
  return q.get("src") === "ask" ? { pos, add, via: "ask" } : { pos, add };
}

/** State of the linked position's OWN venue for this wallet (Jupiter for "jup:", Phoenix for "phx:"). */
export interface VenueRead {
  /** The venue finished its read: not running or queued, and it has data or an error. */
  settled: boolean;
  /** Its latest read failed (with or without older data): the position may exist and not be shown. */
  failed: boolean;
}

/** `v`: the loader's state of that venue (lib/multi/loader.ts VenueState). */
export function venueRead(v: { data?: unknown; error?: string; inflight?: boolean; queued?: boolean } | undefined): VenueRead {
  const settled = !!v && !v.inflight && !v.queued && (v.data !== undefined || !!v.error);
  return { settled, failed: settled && !!v!.error };
}

export type AlertVenue = "jupiter" | "phoenix" | "gmtrade" | "hyperliquid" | "lending";
export const venueOfPosition = (pos: string): AlertVenue =>
  pos.startsWith("phx:") ? "phoenix" : pos.startsWith("gmt:") ? "gmtrade" : pos.startsWith("hl:") ? "hyperliquid" : /^(kamino|marginfi|jlend):/.test(pos) ? "lending" : "jupiter";

export interface AlertFocus<R> {
  /** The row the alert was about, when it is among the wallet's open positions. */
  row: R | null;
  /** Show the add-collateral preview button: the link asked for it AND this position can take collateral now. */
  offerAdd: boolean;
  /**
   * Why there is no row, once that can be said:
   *   "closed"  its venue was read successfully and the position is not there (closed or liquidated);
   *   "unread"  its venue could not be read: the position may still be open;
   *   null      a row was found, or its venue has not answered yet (say nothing).
   */
  missing: "closed" | "unread" | null;
}

/**
 * What the cockpit shows for an alert link. Never returns an instruction to act: only what to offer.
 * The verdict waits for the position's own venue: the other venue answering first says nothing about it.
 */
export function resolveAlertFocus<R extends { id: string }>(params: AlertParams, wallet: string, rows: R[], venue: VenueRead, canAdd: (r: R) => boolean): AlertFocus<R> | null {
  if (!params.pos) return null;
  const row = rows.find((r) => r.id === `${wallet}|${params.pos}`) ?? null;
  return { row, offerAdd: !!row && params.add && canAdd(row), missing: row || !venue.settled ? null : venue.failed ? "unread" : "closed" };
}

/** The positions card that holds a venue's rows, if the board has it (else the highlight cannot be on screen). */
export function highlightCard(order: readonly string[], venue: AlertVenue): "jup" | "phx" | "gmt" | "hl" | "borrow" | null {
  const id = venue === "jupiter" ? "jup" : venue === "phoenix" ? "phx" : venue === "gmtrade" ? "gmt" : venue === "hyperliquid" ? "hl" : "borrow";
  return order.includes(id) ? id : null;
}

// Alert -> action. A Telegram "below" alert carries a link back to the site:
//   <site>/w/<wallet>?pos=<positionId>[&act=add]
// The wallet cockpit scrolls to that position, highlights it and offers the add-collateral (Jupiter) or repay / add
// collateral (Kamino, marginfi) sheet behind a button.
// Nothing is opened, built, simulated or signed from the link itself: `act` is only a hint for which button to show,
// and the sheet opens on a user click like everywhere else. Query strings never reach analytics
// (components/SiteAnalytics.tsx drops them). Pure: used by the worker (lib/alerts/telegram.ts) and by the page.
export const DEFAULT_SITE = "https://solana-liquidation-guard.vercel.app";

/** Position ids as the venues produce them: "jup:<position account>", "phx:<subaccount>:<symbol>", "gmt:<GMTrade
 *  position account>" (lib/gmtrade/wallet.ts), or a borrow
 *  position "kamino:<obligation>" / "marginfi:<account>" / "jlend:<position account>" (lib/lending/wallet.ts). */
const POSITION_ID = /^((jup|gmt):[1-9A-HJ-NP-Za-km-z]{32,44}|phx:\d{1,4}:[A-Za-z0-9_-]{1,24}|(kamino|marginfi|jlend):[1-9A-HJ-NP-Za-km-z]{32,44})$/;
const WALLET = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const isPositionId = (s: unknown): s is string => typeof s === "string" && POSITION_ID.test(s);
const actionable = (pos: string) => pos.startsWith("jup:") || pos.startsWith("kamino:") || pos.startsWith("marginfi:");

/** Site origin for links in messages: an https origin (http only for localhost), else the default. No path, no trailing slash. */
export function siteOrigin(raw: string | undefined | null): string {
  try {
    const u = new URL(raw ?? "");
    if (u.protocol === "https:" || (u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1"))) return u.origin;
  } catch {}
  return DEFAULT_SITE;
}

/**
 * Link for an alert about `positionId` of `wallet`, or null when either is not a well-formed id (the message is then
 * sent without a link rather than with a broken one). `act=add` only for the positions the app can act on: Jupiter
 * Perps (add collateral), Kamino obligations and marginfi accounts (repay or add collateral).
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
  return { pos, add: q.get("act") === "add" && actionable(pos) };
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

export type AlertVenue = "jupiter" | "phoenix" | "gmtrade" | "lending";
export const venueOfPosition = (pos: string): AlertVenue =>
  pos.startsWith("phx:") ? "phoenix" : pos.startsWith("gmt:") ? "gmtrade" : /^(kamino|marginfi|jlend):/.test(pos) ? "lending" : "jupiter";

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
export function highlightCard(order: readonly string[], venue: AlertVenue): "jup" | "phx" | "gmt" | "borrow" | null {
  const id = venue === "jupiter" ? "jup" : venue === "phoenix" ? "phx" : venue === "gmtrade" ? "gmt" : "borrow";
  return order.includes(id) ? id : null;
}

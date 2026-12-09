// State of one venue's card (Positions · Jupiter Perps / Positions · Phoenix) across the wallets on screen.
// Pure. Fail closed:
//   - a venue nobody could read is an error, never an empty "no positions";
//   - a venue that some wallets could read and others could not is "degraded": the rows that exist are shown with a
//     visible "1 of 2 wallets failed" notice, and views built on them (closest, totals) say they may be incomplete.
import { venueStale, type VenueState } from "./loader";

export type VenueCard =
  | { state: "loading" }
  | { state: "error"; error: string }
  /** `failed` of `total` wallets have no current data: `missing` never loaded, `stale` show an old read (max age `ageMs`). */
  | { state: "degraded"; failed: number; total: number; missing: number; stale: number; ageMs: number | null; error: string }
  | { state: "ready" };

const busy = (v: VenueState<unknown>) => !!v.inflight || !!v.queued;

export function venueCard(venues: VenueState<unknown>[], now: number): VenueCard {
  if (!venues.length) return { state: "loading" };
  const withData = venues.filter((v) => v.data !== undefined);
  if (!withData.length) {
    // Nothing read yet: an error only when every wallet's read of this venue failed and none is still running.
    const errors = venues.filter((v) => v.error);
    if (errors.length === venues.length && !venues.some(busy)) return { state: "error", error: errors[0].error! };
    return { state: "loading" };
  }
  // A wallet whose read failed and that never loaded (and is not being retried right now) has rows we cannot see.
  const missing = venues.filter((v) => v.data === undefined && !!v.error && !busy(v));
  const stale = venues.filter((v) => venueStale(v, now));
  if (missing.length || stale.length)
    return {
      state: "degraded",
      failed: missing.length + stale.length,
      total: venues.length,
      missing: missing.length,
      stale: stale.length,
      ageMs: stale.length ? Math.max(...stale.map((v) => now - (v.at ?? 0))) : null,
      error: (missing[0] ?? stale[0]).error!,
    };
  return { state: "ready" };
}

/** "Jupiter Perps: 1 of 2 wallets failed" for a degraded or failed venue, else null. */
export function venueProblem(name: string, v: VenueCard): string | null {
  if (v.state === "error") return `${name} could not be read`;
  if (v.state !== "degraded") return null;
  return `${name}: ${v.failed} of ${v.total} wallet${v.total === 1 ? "" : "s"} failed`;
}

/** One line for views built on both venues (closest, totals): what may be missing, or null when all was read. */
export function incompleteNote(venues: { jupiter: VenueCard; phoenix: VenueCard; gmtrade?: VenueCard; hyperliquid?: VenueCard }): string | null {
  const parts = [venueProblem("Jupiter Perps", venues.jupiter), venueProblem("Phoenix", venues.phoenix), venues.gmtrade ? venueProblem("GMTrade", venues.gmtrade) : null, venues.hyperliquid ? venueProblem("Hyperliquid", venues.hyperliquid) : null].filter(Boolean);
  return parts.length ? `May be missing positions. ${parts.join(" · ")}.` : null;
}

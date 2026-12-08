// State of one venue's card (Positions · Jupiter Perps / Positions · Phoenix) across the wallets on screen.
// Pure. Fail closed: a venue nobody could read is an error, never an empty "no positions".
import { venueStale, type VenueState } from "./loader";

export type VenueCard =
  | { state: "loading" }
  | { state: "error"; error: string }
  | { state: "stale"; ageMs: number; error: string }
  | { state: "ready" };

export function venueCard(venues: VenueState<unknown>[], now: number): VenueCard {
  if (!venues.length) return { state: "loading" };
  const withData = venues.filter((v) => v.data !== undefined);
  const errors = venues.filter((v) => v.error);
  if (!withData.length) {
    // Nothing read yet: an error only when every wallet's read of this venue failed and none is still running.
    if (errors.length === venues.length && !venues.some((v) => v.inflight || v.queued)) return { state: "error", error: errors[0].error! };
    return { state: "loading" };
  }
  const stale = venues.filter((v) => venueStale(v, now));
  if (stale.length) return { state: "stale", ageMs: Math.max(...stale.map((v) => now - (v.at ?? 0))), error: stale[0].error! };
  return { state: "ready" };
}

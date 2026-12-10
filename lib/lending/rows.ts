// Lending positions in the cockpit: rows tagged by wallet, the card state across wallets (fail closed, per protocol),
// the closest-to-liquidation headline across perps and lending, and the rows the alert engines watch. Pure.
import { LENDING_PROTOCOLS, type LendingProtocol } from "../data/lendingSchema";
import { venueCard, type VenueCard } from "../multi/venueState";
import { venueStale, type VenueState } from "../multi/loader";
import type { WalletTag } from "../watchlist/types";
import type { Watched } from "../alerts/crossing";
import { fmtAge } from "../format";
import { positionPair, PROTOCOL_NAME } from "./labels";
import type { LendingPosition, LendingWallet } from "@kroklabs/core/lending/wallet";

export type LendingRow = LendingPosition & {
  /** `${owner}|${position id}`: unique across wallets (the same id scheme as the perps rows). */
  rowId: string;
  owner: string;
  wallet?: WalletTag;
};

export const STALE_LENDING_NOTE = "The latest lending reads failed: numbers are from an earlier read, so the risk is shown as Unknown until a fresh read succeeds.";

/** One wallet's rows. A wallet whose reads have failed for a while keeps its numbers but never a Safe / Watch state. */
export function lendingRows(owner: string, s: VenueState<LendingWallet> | undefined, now: number, tag?: WalletTag): LendingRow[] {
  const w = s?.data;
  if (!w) return [];
  const stale = venueStale(s!, now);
  return w.positions.map((p) => ({
    ...p,
    ...(stale && p.state !== "liquidated" ? { state: "unknown" as const, notes: [...p.notes, STALE_LENDING_NOTE] } : null),
    rowId: `${owner}|${p.id}`,
    owner,
    wallet: tag,
  }));
}

/** Rows ordered closest first: SOL distance, then the health buffer, unknown last. */
export const byLendingRisk = (a: LendingRow, b: LendingRow) => rank(a) - rank(b);
const rank = (r: LendingRow) => (r.state === "unknown" ? Infinity : r.distance ?? r.buffer ?? Infinity);

export interface LendingCardState {
  /** Read state across the wallets on screen (lib/multi/venueState.ts). */
  card: VenueCard;
  /** Protocols that could not be read, with how many of the wallets on screen they failed for. */
  failed: Partial<Record<LendingProtocol, number>>;
  /** One line for the card notice and the closest / summary notices, or null when everything was read. */
  problem: string | null;
  /** Wallets on screen. */
  total: number;
  /** Wallets with a protocol not listed yet (rate-limited scans, retried every refresh): not failed, not empty. */
  pending: number;
  /** "Still listing positions for 3 of 20 wallets ..." or null. */
  pendingNote: string | null;
}

export function lendingCardState(states: VenueState<LendingWallet>[], now: number): LendingCardState {
  const card = venueCard(states, now);
  const failed: Partial<Record<LendingProtocol, number>> = {};
  for (const s of states) for (const p of LENDING_PROTOCOLS) if (s.data?.failed[p]) failed[p] = (failed[p] ?? 0) + 1;
  const parts: string[] = [];
  const n = states.length, ws = (k: number) => `${k} of ${n} wallet${n === 1 ? "" : "s"}`;
  if (card.state === "error") parts.push("Lending positions could not be read");
  else if (card.state === "degraded") parts.push(`Lending: ${card.failed} of ${card.total} wallet${card.total === 1 ? "" : "s"} failed`);
  for (const p of LENDING_PROTOCOLS) if (failed[p]) parts.push(`${PROTOCOL_NAME[p]} could not be read for ${ws(failed[p]!)}`);
  // Re-listing failed: the previous list is used; new positions opened since may be missing.
  for (const p of LENDING_PROTOCOLS) {
    const ats = states.map((s) => s.data?.outdated?.[p]).filter((x): x is number => typeof x === "number");
    if (ats.length) parts.push(`${PROTOCOL_NAME[p]} position list may be out of date for ${ws(ats.length)} (re-listing failed; listed ${fmtAge(now - Math.min(...ats))} ago)`);
  }
  const pending = states.filter((s) => s.data?.pending && Object.keys(s.data.pending).length).length;
  return {
    card,
    failed,
    problem: parts.length ? parts.join(" · ") : null,
    total: n,
    pending,
    pendingNote: pending ? `Still listing positions for ${ws(pending)} (paced to the RPC's limit; continues at each refresh)` : null,
  };
}

/**
 * How close a borrow position is to liquidation, in the metric that binds it: the SOL move when a SOL price triggers
 * it (0 when already past), else its health buffer (how much its weighted collateral can lose). null when unknown.
 */
export function lendingRisk(r: Pick<LendingPosition, "state" | "distance" | "buffer">): { value: number; kind: "sol" | "buffer" } | null {
  if (r.state === "unknown") return null;
  if (r.distance !== null) return { value: r.distance, kind: "sol" };
  return r.buffer !== null ? { value: r.buffer, kind: "buffer" } : null;
}

/** The lending row closest to liquidation (known risk only) by its binding metric, SOL move or health buffer, or null. */
export function closestLending(rows: LendingRow[]): LendingRow | null {
  return (
    rows
      .map((r) => ({ r, k: lendingRisk(r) }))
      .filter((x) => x.k !== null)
      .sort((a, b) => a.k!.value - b.k!.value)[0]?.r ?? null
  );
}

/** Alert label: "Kamino JitoSOL / USDC". */
export const lendingLabel = (r: Pick<LendingPosition, "protocol" | "collateral" | "debt">) => `${PROTOCOL_NAME[r.protocol]} ${positionPair(r)}`;

/**
 * What the alert engines watch for a lending position (lib/alerts/crossing.ts), with the same % threshold as perps:
 * the SOL move to the threshold when a SOL price triggers it; the health buffer when none does (hedged, no SOL leg, a
 * JLP leg; owner decision 2026-12-08); "liquidated" when already past the threshold. One id per position whatever the
 * metric, so a position switching metric while below the line does not alert again. Unknown positions carry no
 * distance: they keep their alert state and never "recover".
 */
export function lendingWatched(r: LendingRow): Watched {
  const k = lendingRisk(r);
  const past = r.trigger === "past" && r.state === "liquidated";
  return {
    id: r.rowId,
    label: lendingLabel(r),
    distance: past || !k ? null : k.value,
    liquidated: past,
    unknown: r.state === "unknown",
    ...(k && !past ? { metric: k.kind } : null),
  };
}

/** Sum of debt / collateral over rows with finite numbers (unpriced legs are left out and counted). */
export function lendingTotals(rows: LendingRow[]): { debtUsd: number; collateralUsd: number; positions: number; unpriced: number; wallets: number } {
  const ok = rows.filter((r) => Number.isFinite(r.debtUsd) && Number.isFinite(r.collateralUsd));
  return {
    debtUsd: ok.reduce((s, r) => s + r.debtUsd, 0),
    collateralUsd: ok.reduce((s, r) => s + r.collateralUsd, 0),
    positions: rows.length,
    unpriced: rows.length - ok.length,
    wallets: new Set(rows.map((r) => r.owner)).size,
  };
}

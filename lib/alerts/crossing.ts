// Shared alert types and text, used by the in-tab alert and the Telegram worker. Pure. The crossing logic itself
// (tiers, hysteresis, cool-downs) is lib/alerts/tiers.ts.
export const HYSTERESIS = 0.005; // 0.5 percentage points

export interface Watched {
  id: string;
  label: string;
  distance: number | null;
  liquidated?: boolean;
  unknown?: boolean;
  /** Status text detail (borrow positions: where SOL liquidates it, or why it has no SOL distance). */
  detail?: string;
  /** What `distance` measures: absent = the mark move (perps); "sol" = the SOL move to a lending threshold; "buffer" =
   *  a lending position's health buffer (no SOL price triggers it; docs/lending-positions.md). */
  metric?: "sol" | "buffer";
  /** Context for the alert text: the price that moves the distance (perps: the market's mark; lending: SOL) and the
   *  price that liquidates. Optional; absent or null parts are left out of the message. */
  price?: PriceContext;
}
export interface PriceContext { asset: string; mark: number | null; liq: number | null }
/** A wallet read: positions that could be read, plus venues that could not (errors are never "no positions"). */
export interface ReadResult { items: Watched[]; errors: string[] }
export const asReadResult = (r: Watched[] | ReadResult): ReadResult => (Array.isArray(r) ? { items: r, errors: [] } : r);

/** Alert tiers, named like the app's risk levels (components/ui/risk.tsx) plus "imminent". "safe" = above the line. */
export type Tier = "safe" | "watch" | "danger" | "imminent" | "liquidated";
export interface AlertEvent {
  id: string;
  label: string;
  /** "below": the position reached `tier` (or got materially worse in it, `worse`); "recovered": back above the line. */
  kind: "below" | "recovered";
  tier: Tier;
  /** Same tier as the last alert, but the distance has at least halved since (lib/alerts/tiers.ts). */
  worse?: boolean;
  distance: number | null;
  metric?: "sol" | "buffer";
  /** The watch line used for this position (a fraction): the user's own, or its protocol's default. */
  line: number;
  price?: PriceContext;
}

/** "4.2% to liquidation", "4.1% SOL move to liquidation", "health buffer 3.8%", or past liquidation: which metric fired. */
export function distanceText(e: Pick<AlertEvent, "distance" | "metric">): string {
  if (e.distance === null) return "at or past its liquidation price";
  const p = `${(e.distance * 100).toFixed(1)}%`;
  return e.metric === "buffer" ? `health buffer ${p}` : e.metric === "sol" ? `${p} SOL move to liquidation` : `${p} to liquidation`;
}

export function clampThreshold(pct: number): number {
  if (!Number.isFinite(pct)) return 10;
  return Math.min(50, Math.max(0.5, Math.round(pct * 10) / 10));
}

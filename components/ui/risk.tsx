// Risk level = the data contract's RiskState refined for display: colour + icon + text, never colour alone.
//   safe (>= 10% away) · watch (5–10%) · danger (< 5%) · liquidated (at or past the liquidation price) · unknown
import type { RiskState } from "@kroklabs/core/risk-core/types";
import { Alert, CheckCircle, Eye, Help, XOctagon } from "./icons";
import { Badge, Pill } from "./primitives";

export type RiskLevel = "safe" | "watch" | "danger" | "liquidated" | "unknown";
export const DANGER_BELOW = 0.05;
/** Full scale of the distance gauge (40% away or more = full bar). */
export const GAUGE_FULL = 0.4;

/** Gauge fill 0..1 (scaleX of the bar; also the x of a dot on the depth strip). */
export const gaugeFill = (distance: number | null | undefined): number =>
  distance === null || distance === undefined || !Number.isFinite(distance) ? 0 : Math.max(0, Math.min(1, distance / GAUGE_FULL));

export function riskLevel(state: RiskState, distance: number | null | undefined): RiskLevel {
  if (state === "liquidated") return "liquidated";
  if (state === "unknown") return "unknown";
  if (state === "safe") return "safe";
  return distance !== null && distance !== undefined && distance < DANGER_BELOW ? "danger" : "watch";
}

const META: Record<RiskLevel, { label: string; Icon: typeof Alert }> = {
  safe: { label: "Safe", Icon: CheckCircle },
  watch: { label: "Watch", Icon: Eye },
  danger: { label: "Danger", Icon: Alert },
  liquidated: { label: "Liquidated", Icon: XOctagon },
  unknown: { label: "Unknown", Icon: Help },
};

export function RiskBadge({ level, label }: { level: RiskLevel; label?: string }) {
  const { Icon, label: l } = META[level];
  return (
    <Badge level={level}>
      <Icon size={13} strokeWidth={2.2} />
      {label ?? l}
    </Badge>
  );
}

/** The level's icon alone (decorative: the level is also given as text next to it). */
export function RiskIcon({ level, size = 14, className }: { level: RiskLevel; size?: number; className?: string }) {
  const { Icon } = META[level];
  return <Icon size={size} strokeWidth={2.2} className={className} />;
}

/** Sparkline-style distance bar: left edge = liquidation, ticks at 5% and 10%, full at 40%+. Decorative (text is beside it).
 *  The fill is scaled with a transform (--v), never resized: a tick costs no layout. */
export function DistanceBar({ distance, level, className = "" }: { distance: number | null; level: RiskLevel; className?: string }) {
  return (
    <div className={`gauge ${className}`} data-level={level} aria-hidden>
      <i style={{ ["--v" as string]: level === "liquidated" ? 1 : gaugeFill(distance), opacity: level === "liquidated" ? 0.35 : 1 }} />
    </div>
  );
}

export function SidePill({ side }: { side: "long" | "short" }) {
  return <Pill side={side}>{side === "long" ? "Long" : "Short"}</Pill>;
}

// Risk level = the data contract's RiskState refined for display: colour + icon + text, never colour alone.
//   safe (>= 10% away) · watch (5–10%) · danger (< 5%) · liquidated (at or past the liquidation price) · unknown
import type { RiskState } from "@/lib/risk-core/types";
import { Alert, CheckCircle, Eye, Help, XOctagon } from "./icons";

export type RiskLevel = "safe" | "watch" | "danger" | "liquidated" | "unknown";
export const DANGER_BELOW = 0.05;
/** Full scale of the distance gauge (40% away or more = full bar). */
export const GAUGE_FULL = 0.4;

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
  unknown: { label: "No data", Icon: Help },
};

export function RiskBadge({ level, label }: { level: RiskLevel; label?: string }) {
  const { Icon, label: l } = META[level];
  return (
    <span className="badge" data-level={level}>
      <Icon size={13} strokeWidth={2.2} />
      {label ?? l}
    </span>
  );
}

/** Sparkline-style distance bar: left edge = liquidation, ticks at 5% and 10%, full at 40%+. Decorative (text is beside it). */
export function DistanceBar({ distance, level, className = "" }: { distance: number | null; level: RiskLevel; className?: string }) {
  const f = distance === null || !Number.isFinite(distance) ? 0 : Math.max(0, Math.min(1, distance / GAUGE_FULL));
  return (
    <div className={`gauge ${className}`} data-level={level} aria-hidden>
      <i style={{ width: `${level === "liquidated" ? 100 : f * 100}%`, opacity: level === "liquidated" ? 0.35 : 1 }} />
    </div>
  );
}

export function SidePill({ side }: { side: "long" | "short" }) {
  return <span className={`pill ${side === "long" ? "pill-long" : "pill-short"}`}>{side === "long" ? "Long" : "Short"}</span>;
}

"use client";
// One side of a before/after picture in the action sheets: liquidation price + the distance gauge.
import { useTween } from "@/components/ui/hooks";
import { DistanceBar, riskLevel } from "@/components/ui/risk";
import { riskState } from "@kroklabs/core/risk-core/types";
import { fmtPct, fmtPrice } from "@/lib/format";

/** One side of the before/after picture: liquidation price + the distance gauge. */
export default function LiqSide({ title, liq, dist, strong = false }: { title: string; liq: number | null; dist: number | null; strong?: boolean }) {
  const d = useTween(dist);
  const level = dist === null ? "unknown" : riskLevel(riskState(dist), dist);
  return (
    <div className="min-w-0" data-level={level}>
      <div className="text-[11px] uppercase tracking-wider text-faint">{title}</div>
      <div className={`num truncate text-[20px] tracking-tight ${strong ? "font-semibold" : "text-muted"}`}>{liq === null ? "—" : fmtPrice(liq)}</div>
      <div className="mt-1.5 flex items-center gap-2">
        <DistanceBar distance={d} level={level} className="flex-1" />
        <span className={`num w-12 text-right text-[13px] ${strong ? "lvl-text font-semibold" : "text-muted"}`}>{fmtPct(d)}</span>
      </div>
    </div>
  );
}

"use client";
// "If liquidated ≈ $57 penalty · $5.7k of $57k debt repaid": what a liquidation would cost at the liquidation price
// (packages/core/src/risk-core/liqCost.ts). One line inside the places that already show the position (action sheets, Closest card,
// phone view top position); the rule lives in the info popover and on /method#liq-cost.
import type { LiqCost } from "@kroklabs/core/risk-core/liqCost";
import { liqCostHow, liqCostText } from "@kroklabs/core/risk-core/liqCost";
import InfoPopover from "./InfoPopover";

export default function LiqCostLine({ cost, className = "" }: { cost: LiqCost | null | undefined; className?: string }) {
  const text = liqCostText(cost);
  if (!cost || !text) return null;
  return (
    <p className={`flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[13px] ${className}`} data-testid="liq-cost" data-venue={cost.venue}>
      <span className="text-muted">If liquidated</span>
      <span className="inline-flex items-center gap-1.5">
        <b className="font-semibold tabular-nums text-ink">{text}</b>
        <InfoPopover label="the liquidation cost" anchor="liq-cost">
          {liqCostHow(cost)}
        </InfoPopover>
      </span>
    </p>
  );
}

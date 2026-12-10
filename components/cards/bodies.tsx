"use client";
// Card bodies shared by the cockpit board and the map page (same numbers, same markup, one place).
import Odometer from "@/components/ui/Odometer";
import { ArrowDown, ArrowUp } from "@/components/ui/icons";
import type { SideSum } from "@kroklabs/core/map/queries";
import { fmtUsd } from "@/lib/format";

/** Real open interest liquidated by a `pct`% move: longs below the mark, shorts above. */
export function MoveBody({ w, pct, title }: { w: { long: SideSum; short: SideSum }; pct: number; title?: string }) {
  return (
    <div className="movelist" data-testid={`move-${pct}`}>
      {title && <div className="eyebrow">{title}</div>}
      <div className="flex items-center gap-1.5">
        <ArrowDown size={15} className="shrink-0 text-long" />
        <span className="v num">
          <Odometer text={fmtUsd(w.long.usd, { compact: true })} />
        </span>
      </div>
      <span className="s num">
        {w.long.n.toLocaleString("en-US")} longs<span className="sr-only"> liquidated by −{pct}%</span>
      </span>
      <div className="mt-1 flex items-center gap-1.5">
        <ArrowUp size={15} className="shrink-0 text-short" />
        <span className="v num">
          <Odometer text={fmtUsd(w.short.usd, { compact: true })} />
        </span>
      </div>
      <span className="s num">
        {w.short.n.toLocaleString("en-US")} shorts<span className="sr-only"> liquidated by +{pct}%</span>
      </span>
    </div>
  );
}

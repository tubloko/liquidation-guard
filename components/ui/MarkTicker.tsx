"use client";
// Header ticker: the live SOL mark with the tick ring. Hidden on phones (the cockpit cards carry the numbers there).
import { useLiveMark, LIVE_MARKS_MS } from "@/lib/hooks/useLiveMarks";
import { fmtPrice } from "@/lib/format";
import Odometer from "./Odometer";
import TickRing from "./TickRing";

export default function MarkTicker({ className = "" }: { className?: string }) {
  const sol = useLiveMark("SOL");
  return (
    <span className={`chip ${className}`} title="Live Jupiter mark, updates every 5 s while this tab is visible" data-testid="mark-ticker">
      <TickRing tick={sol.updatedAt} periodMs={LIVE_MARKS_MS} />
      <span>SOL</span>
      <span className="num text-ink">{sol.data === undefined ? "—" : <Odometer text={fmtPrice(sol.data)} value={sol.data} />}</span>
    </span>
  );
}

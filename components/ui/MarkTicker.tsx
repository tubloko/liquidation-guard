"use client";
// Header ticker: the live SOL mark with the tick ring. It exists (and reads the price) only on screens wide enough
// to show it; on narrower ones it is not mounted, so it costs no request there. Slow cadence: a page that needs
// faster marks (cockpit with open SOL positions, the SOL map) subscribes itself and the ticker follows for free.
import { useEffect, useState } from "react";
import { useLiveMark, SLOW_MARKS_MS } from "@/lib/hooks/useLiveMarks";
import { fmtPrice } from "@/lib/format";
import Odometer from "./Odometer";
import TickRing from "./TickRing";
import { Chip } from "./primitives";

/** Same breakpoint as the header layout (Tailwind `xl`). */
export const TICKER_MIN_WIDTH = "(min-width: 1280px)";

export default function MarkTicker({ className = "" }: { className?: string }) {
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia?.(TICKER_MIN_WIDTH);
    if (!mq) return;
    const on = () => setWide(mq.matches);
    on();
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, []);
  return wide ? <Ticker className={className} /> : null;
}

function Ticker({ className }: { className: string }) {
  const sol = useLiveMark("SOL", SLOW_MARKS_MS);
  // The ring shows the time since the last read: it restarts on each one, whatever cadence the page reads at.
  const [period, setPeriod] = useState(SLOW_MARKS_MS);
  const [last, setLast] = useState(0);
  if (sol.updatedAt !== last) {
    if (last && sol.updatedAt - last > 1000) setPeriod(Math.min(SLOW_MARKS_MS, Math.round((sol.updatedAt - last) / 1000) * 1000));
    setLast(sol.updatedAt);
  }
  return (
    <Chip className={className} title="Live Jupiter mark while this tab is visible" data-testid="mark-ticker">
      <TickRing tick={sol.updatedAt} periodMs={period} />
      <span>SOL</span>
      <span className="num text-ink">{sol.data === undefined ? "—" : <Odometer text={fmtPrice(sol.data)} value={sol.data} />}</span>
    </Chip>
  );
}

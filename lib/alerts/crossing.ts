// M6 crossing logic, shared by the in-tab alert and the Telegram worker. Pure.
// Fires once when a position's distance drops below the threshold; re-arms only after it recovers above
// threshold + hysteresis, so a distance hovering around the line does not notify on every refresh.
export const HYSTERESIS = 0.005; // 0.5 percentage points

export interface Watched {
  id: string;
  label: string;
  distance: number | null;
  liquidated?: boolean;
  unknown?: boolean;
  /** Status text detail (borrow positions: where SOL liquidates it, or why it has no SOL distance). */
  detail?: string;
}
/** A wallet read: positions that could be read, plus venues that could not (errors are never "no positions"). */
export interface ReadResult { items: Watched[]; errors: string[] }
export const asReadResult = (r: Watched[] | ReadResult): ReadResult => (Array.isArray(r) ? { items: r, errors: [] } : r);
export interface AlertEvent { id: string; label: string; kind: "below" | "recovered"; distance: number | null }

/** `armed` holds ids currently BELOW (already alerted). Returns events and the next set. Unknown distances are ignored. */
export function detectCrossings(items: Watched[], threshold: number, armed: ReadonlySet<string>): { events: AlertEvent[]; next: Set<string> } {
  const next = new Set<string>();
  const events: AlertEvent[] = [];
  const seen = new Set(items.map((i) => i.id));
  for (const it of items) {
    const d = it.liquidated ? -1 : it.distance;
    if (d === null || !Number.isFinite(d)) {
      if (armed.has(it.id)) next.add(it.id); // keep state while unknown
      continue;
    }
    const was = armed.has(it.id);
    if (d < threshold) {
      next.add(it.id);
      if (!was) events.push({ id: it.id, label: it.label, kind: "below", distance: it.liquidated ? null : d });
    } else if (was && d < threshold + HYSTERESIS) {
      next.add(it.id); // inside the hysteresis band: stay alerted, no event
    } else if (was) {
      events.push({ id: it.id, label: it.label, kind: "recovered", distance: d });
    }
  }
  // Positions that disappeared (closed) are dropped silently.
  for (const id of armed) if (!seen.has(id)) next.delete(id);
  return { events, next };
}

export function clampThreshold(pct: number): number {
  if (!Number.isFinite(pct)) return 10;
  return Math.min(50, Math.max(0.5, Math.round(pct * 10) / 10));
}

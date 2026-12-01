// Age of a market-map snapshot. The collector is a GitHub Actions schedule, which GitHub runs late or skips under
// load, so every view that uses the map against the live mark shows the snapshot age and degrades with it.
export const MAP_STALE_MS = 30 * 60_000; //  older: numbers stay, with a visible "snapshot N old" warning
export const MAP_EXPIRED_MS = 6 * 3_600_000; // older: the overlay is not used at all (too far from the live book)

export type Freshness = "fresh" | "stale" | "expired" | "unknown";

export function mapFreshness(generatedAt: string | undefined | null, nowMs: number): { ageMs: number | null; level: Freshness } {
  const t = generatedAt ? Date.parse(generatedAt) : NaN;
  if (!Number.isFinite(t)) return { ageMs: null, level: "unknown" };
  const ageMs = Math.max(0, nowMs - t);
  return { ageMs, level: ageMs > MAP_EXPIRED_MS ? "expired" : ageMs > MAP_STALE_MS ? "stale" : "fresh" };
}

/** Drops maps that are too old (or undated) to compare with the live mark. */
export function usableMaps<T extends { generatedAt: string }>(maps: Partial<Record<string, T>>, nowMs: number): Partial<Record<string, T>> {
  const out: Partial<Record<string, T>> = {};
  for (const [k, m] of Object.entries(maps)) {
    const f = m && mapFreshness(m.generatedAt, nowMs).level;
    if (m && (f === "fresh" || f === "stale")) out[k] = m;
  }
  return out;
}

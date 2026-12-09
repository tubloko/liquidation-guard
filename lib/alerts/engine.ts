// In-tab alert engine (pure). One engine per tab watches several scopes at once: "all" (every position of every
// watched wallet) and one scope per wallet. Each scope has its own setting (on / threshold) and its own memory of
// which positions are already below the line, so:
//   - looking at one wallet never switches the all-wallets alert off;
//   - going all -> wallet A -> all does not alert again for positions that were already below;
//   - an alert does not depend on any card being on the board.
// A scope's memory is cleared only when its setting changes (a new threshold re-evaluates from scratch) or it is off.
// Tiers (Watch, Danger, Imminent, Liquidated), cool-downs and per-protocol default lines: lib/alerts/tiers.ts, the same
// rules as the Telegram worker.
import type { AlertEvent, Watched } from "./crossing";
import { stepTiers, TIER_RANK, type TierState } from "./tiers";

export const ALL_SCOPE = "all";
/** `pct`: the user's own watch line in %, or null = each protocol's default line (lib/alerts/tiers.ts DEFAULT_LINE). */
export interface AlertSetting { on: boolean; pct: number | null }
export const DEFAULT_ALERT_SETTING: AlertSetting = { on: false, pct: null };
export interface ScopeInput { key: string; setting: AlertSetting; items: Watched[] }
export interface ScopeEvents { key: string; pct: number | null; events: AlertEvent[] }

export class AlertEngine {
  private armed = new Map<string, { sig: string; state: TierState }>();
  constructor(private readonly now: () => number = Date.now) {}

  /** Evaluate every scope against the latest rows. Returns only scopes with new events. */
  step(scopes: ScopeInput[]): ScopeEvents[] {
    const out: ScopeEvents[] = [];
    for (const s of scopes) {
      if (!s.setting.on) {
        this.armed.delete(s.key);
        continue;
      }
      const sig = String(s.setting.pct ?? "auto");
      const prev = this.armed.get(s.key);
      // No rows at all (wallets still loading, a failed read): keep the memory, alert nothing.
      if (s.items.length === 0) continue;
      const pct = s.setting.pct;
      const { events, next } = stepTiers(s.items, pct === null ? null : pct / 100, prev && prev.sig === sig ? prev.state : {}, this.now());
      this.armed.set(s.key, { sig, state: next });
      if (events.length) out.push({ key: s.key, pct: s.setting.pct, events });
    }
    return out;
  }

  /** Ids currently below the line in a scope (tests, debugging). */
  below(key: string): string[] {
    return Object.entries(this.armed.get(key)?.state ?? {})
      .filter(([, p]) => TIER_RANK[p.c] > 0)
      .map(([id]) => id);
  }
}

/** The scopes of a cockpit: all rows, plus each wallet's rows. `ownerOf` maps a row to its wallet. */
export function buildScopes<T extends Watched>(rows: T[], wallets: string[], ownerOf: (r: T) => string, setting: (key: string) => AlertSetting): ScopeInput[] {
  const by = new Map<string, T[]>(wallets.map((w) => [w, []]));
  for (const r of rows) by.get(ownerOf(r))?.push(r);
  return [{ key: ALL_SCOPE, setting: setting(ALL_SCOPE), items: rows }, ...wallets.map((w) => ({ key: w, setting: setting(w), items: by.get(w)! }))];
}

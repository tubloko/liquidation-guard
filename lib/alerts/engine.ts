// In-tab alert engine (pure). One engine per tab watches several scopes at once: "all" (every position of every
// watched wallet) and one scope per wallet. Each scope has its own setting (on / threshold) and its own memory of
// which positions are already below the line, so:
//   - looking at one wallet never switches the all-wallets alert off;
//   - going all -> wallet A -> all does not alert again for positions that were already below;
//   - an alert does not depend on any card being on the board.
// A scope's memory is cleared only when its setting changes (a new threshold re-evaluates from scratch) or it is off.
import { detectCrossings, type AlertEvent, type Watched } from "./crossing";

export const ALL_SCOPE = "all";
export interface AlertSetting { on: boolean; pct: number }
export const DEFAULT_ALERT_SETTING: AlertSetting = { on: false, pct: 10 };
export interface ScopeInput { key: string; setting: AlertSetting; items: Watched[] }
export interface ScopeEvents { key: string; pct: number; events: AlertEvent[] }

export class AlertEngine {
  private armed = new Map<string, { sig: string; ids: Set<string> }>();

  /** Evaluate every scope against the latest rows. Returns only scopes with new events. */
  step(scopes: ScopeInput[]): ScopeEvents[] {
    const out: ScopeEvents[] = [];
    for (const s of scopes) {
      if (!s.setting.on) {
        this.armed.delete(s.key);
        continue;
      }
      const sig = String(s.setting.pct);
      const prev = this.armed.get(s.key);
      // No rows at all (wallets still loading, a failed read): keep the memory, alert nothing.
      if (s.items.length === 0) continue;
      const { events, next } = detectCrossings(s.items, s.setting.pct / 100, prev && prev.sig === sig ? prev.ids : new Set());
      this.armed.set(s.key, { sig, ids: next });
      if (events.length) out.push({ key: s.key, pct: s.setting.pct, events });
    }
    return out;
  }

  /** Ids currently below the line in a scope (tests, debugging). */
  below(key: string): string[] {
    return [...(this.armed.get(key)?.ids ?? [])];
  }
}

/** The scopes of a cockpit: all rows, plus each wallet's rows. `ownerOf` maps a row to its wallet. */
export function buildScopes<T extends Watched>(rows: T[], wallets: string[], ownerOf: (r: T) => string, setting: (key: string) => AlertSetting): ScopeInput[] {
  const by = new Map<string, T[]>(wallets.map((w) => [w, []]));
  for (const r of rows) by.get(ownerOf(r))?.push(r);
  return [{ key: ALL_SCOPE, setting: setting(ALL_SCOPE), items: rows }, ...wallets.map((w) => ({ key: w, setting: setting(w), items: by.get(w)! }))];
}

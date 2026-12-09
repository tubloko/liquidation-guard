// Alert tiers (alerts v2, 2026-12-09), shared by the in-tab alert and the Telegram worker. Pure.
//
// Each position has a watch line: the user's own % or, by default, its protocol's line (DEFAULT_LINE). Danger is half
// the line and Imminent a quarter, so each step means "the distance halved". Liquidations on Solana land the moment the
// price crosses (Kamino winners in the same slot as their own fresh price, 798 of 802; marginfi winners push their own
// Pyth price in the same slot; Jupiter Lend 53 % in the same block as the oracle update: research/keeper
// 2026-11-30-competitor-speed-solana), so an alert only helps BEFORE the line: the lines leave room for the price move
// between two checks plus the time to act (docs/alerts.md has the numbers).
//
// Semantics (the old single-line crossing logic, extended):
//   - one alert per tier crossing, not per refresh; hysteresis (HYSTERESIS) so a distance hovering at a boundary
//     neither re-alerts nor flaps;
//   - a higher tier than the last alert is sent at once; the same or a lower tier again (after the position improved
//     and came back) only after REPEAT_COOLDOWN_MS since the last alert, else it waits (deferred, not lost);
//   - inside the same tier, a distance that halved since the last alert re-alerts ("worse"), at most every
//     WORSE_COOLDOWN_MS;
//   - back above the line + hysteresis: one "recovered" event, only if an alert was sent in this episode; it restarts
//     the cool-down, so a position flapping around the line sends at most one alert + one recovery per 30 min;
//   - unknown distance keeps the state, closed positions are dropped silently, "liquidated" is sent once.
import { HYSTERESIS, type AlertEvent, type Tier, type Watched } from "./crossing";

export type AlertProtocol = "jupiter" | "phoenix" | "gmtrade" | "hyperliquid" | "kamino" | "marginfi" | "jlend";
export const ALERT_PROTOCOLS: AlertProtocol[] = ["jupiter", "phoenix", "gmtrade", "hyperliquid", "kamino", "marginfi", "jlend"];
export const PROTOCOL_LABEL: Record<AlertProtocol, string> = {
  jupiter: "Jupiter Perps",
  phoenix: "Phoenix",
  gmtrade: "GMTrade",
  hyperliquid: "Hyperliquid",
  kamino: "Kamino",
  marginfi: "marginfi",
  jlend: "Jupiter Lend",
};

/**
 * Default watch line per protocol (fraction). Danger = half, Imminent = a quarter. Grounded in (docs/alerts.md):
 * SOL's adverse move within 30 min exceeded 4.6 % in 1 of 1,000 windows over the year to 2026-12-09 (ETH 4.7 %,
 * BTC 3.5 %; Binance 5-min candles, secondary), so Danger at 5 % covers a late check plus time to act. Kamino and
 * marginfi liquidators use a fresher price than the one stored on chain that we read (Kamino: own Lazer post in the
 * liquidation slot; marginfi: own Pyth push, bank prices up to ~4-5 min old between pushes), so their lines are higher.
 * Hyperliquid sends a position to the book as soon as its mark crosses (docs/hyperliquid.md: liquidations every
 * block, the mark we read is the one it liquidates on), like the Solana perps, so it shares their line.
 */
export const DEFAULT_LINE: Record<AlertProtocol, number> = {
  jupiter: 0.1,
  phoenix: 0.1,
  gmtrade: 0.1,
  hyperliquid: 0.1,
  kamino: 0.12,
  marginfi: 0.12,
  jlend: 0.1,
};
/** One line per protocol for the alerts info popover (UI copy: ≤ 20 words each). */
export const DEFAULT_WHY: Record<AlertProtocol, string> = {
  jupiter: "Liquidation closes the whole position. Same line as the Watch level.",
  phoenix: "Same line as the Watch level.",
  gmtrade: "Same line as the other perps. GMTrade numbers are unverified.",
  hyperliquid: "Sent to the book the moment the mark crosses, on the mark we read. Same line as the other perps.",
  kamino: "Liquidators act in the same slot on a fresher price than ours, so the line sits higher.",
  marginfi: "Liquidators push their own price in the same slot. The bank price we read can be 4 min old.",
  jlend: "Liquidated on the public oracle update itself, which our price follows within 0.1%.",
};

/** A repeat of the same (or a lower) tier waits this long after the last alert of that position. */
export const REPEAT_COOLDOWN_MS = 30 * 60_000;
/** "Worse" (distance halved inside the same tier) at most this often per position. */
export const WORSE_COOLDOWN_MS = 15 * 60_000;

export const TIER_RANK: Record<Tier, number> = { safe: 0, watch: 1, danger: 2, imminent: 3, liquidated: 4 };
export const TIER_NAME: Record<Tier, string> = { safe: "Safe", watch: "Watch", danger: "Danger", imminent: "Imminent", liquidated: "Liquidated" };

/** The protocol of a position id ("jup:…", "kamino:…"), with or without the cockpit's "<wallet>|" prefix. */
export function protocolOf(id: string): AlertProtocol {
  const pos = id.slice(id.lastIndexOf("|") + 1);
  if (pos.startsWith("phx:")) return "phoenix";
  if (pos.startsWith("gmt:")) return "gmtrade";
  if (pos.startsWith("hl:")) return "hyperliquid";
  if (pos.startsWith("kamino:")) return "kamino";
  if (pos.startsWith("marginfi:")) return "marginfi";
  if (pos.startsWith("jlend:")) return "jlend";
  return "jupiter";
}

export interface Lines { watch: number; danger: number; imminent: number }
export const linesFor = (watch: number): Lines => ({ watch, danger: watch / 2, imminent: watch / 4 });
/** The watch line of a position: `custom` (a fraction) when the user set one, else its protocol's default. */
export const watchLine = (id: string, custom: number | null | undefined): number => (custom && custom > 0 ? custom : DEFAULT_LINE[protocolOf(id)]);

const BOUND: Record<"watch" | "danger" | "imminent", keyof Lines> = { watch: "watch", danger: "danger", imminent: "imminent" };
const LADDER: Tier[] = ["safe", "watch", "danger", "imminent", "liquidated"];

/**
 * Tier of a distance, with hysteresis against `prev`: a position leaves a tier only once it is HYSTERESIS above that
 * tier's line. null = unknown (no distance and not liquidated).
 */
export function tierOf(distance: number | null, liquidated: boolean | undefined, lines: Lines, prev: Tier = "safe"): Tier | null {
  if (liquidated) return "liquidated";
  if (distance === null || !Number.isFinite(distance)) return null;
  const raw: Tier = distance < lines.imminent ? "imminent" : distance < lines.danger ? "danger" : distance < lines.watch ? "watch" : "safe";
  if (prev === "liquidated" || TIER_RANK[prev] <= TIER_RANK[raw]) return raw;
  // Improving: step down only past each line + hysteresis.
  for (let r = TIER_RANK[prev]; r > TIER_RANK[raw]; r--) {
    const t = LADDER[r] as "watch" | "danger" | "imminent";
    if (distance < lines[BOUND[t]] + HYSTERESIS) return t;
  }
  return raw;
}

/** Per-position memory. `c`: current tier (hysteresis); `a`: the tier the user last heard about in this episode
 *  (lowered silently when the position improves, so coming back alerts again); `t`/`d`/`at`: the last alert sent. */
export interface PosState { c: Tier; a: Tier; t?: Tier; d?: number | null; at?: number }
export type TierState = Record<string, PosState>;

/** Reads a stored state: the v2 object, or the v1 array of ids that were below the single line (treated as "watch"
 *  already alerted, so a v1 subscriber hears only about a worse tier, not the same crossing again). */
export function parseTierState(raw: string | null): TierState {
  if (!raw) return {};
  try {
    const j = JSON.parse(raw);
    if (Array.isArray(j)) return Object.fromEntries(j.filter((x) => typeof x === "string").map((id: string) => [id, { c: "watch", a: "watch" } as PosState]));
    return j && typeof j === "object" ? (j as TierState) : {};
  } catch {
    return {};
  }
}

export interface TierStep {
  events: AlertEvent[];
  /** State after this step, assuming every event was delivered. */
  next: TierState;
  /** For each event's id: the state to keep instead when that event could not be delivered (it is then re-evaluated
   *  at the next check). */
  undo: TierState;
}

/**
 * One check of a scope's positions. `custom`: the user's own line (fraction) for every position, or null for each
 * protocol's default.
 */
export function stepTiers(items: Watched[], custom: number | null, prev: TierState, now: number): TierStep {
  const next: TierState = {};
  const undo: TierState = {};
  const events: AlertEvent[] = [];
  for (const it of items) {
    const p = prev[it.id];
    const line = watchLine(it.id, custom);
    const cur = tierOf(it.distance, it.liquidated, linesFor(line), p?.c ?? "safe");
    if (cur === null) {
      if (p) next[it.id] = p; // unknown: keep the state, alert nothing
      continue;
    }
    const a = p?.a ?? "safe";
    const d = it.liquidated ? null : it.distance;
    const st: PosState = { ...p, c: cur, a };
    const ev = (extra: Partial<AlertEvent> = {}): AlertEvent => ({
      id: it.id,
      label: it.label,
      kind: "below",
      tier: cur,
      distance: d,
      line,
      ...(it.metric ? { metric: it.metric } : null),
      ...(it.price ? { price: it.price } : null),
      ...extra,
    });
    const sent = () => {
      undo[it.id] = p ? { ...p, c: cur } : { c: cur, a: "safe" };
      st.t = cur;
      st.d = d;
      st.at = now;
    };
    const since = p?.at === undefined ? Infinity : now - p.at;
    if (cur === "safe") {
      if (TIER_RANK[a] > 0) {
        events.push(ev({ kind: "recovered" }));
        undo[it.id] = { ...st };
        st.a = "safe";
        st.at = now; // the recovery message restarts the cool-down: a position flapping at the line stays quiet
      }
      // Keep a safe position only while its last alert's cool-down runs (flapping protection).
      if (st.a === "safe" && !(since < REPEAT_COOLDOWN_MS) && !undo[it.id]) continue;
    } else if (TIER_RANK[cur] > TIER_RANK[a]) {
      const higherThanLast = !p?.t || TIER_RANK[cur] > TIER_RANK[p.t];
      if (higherThanLast || since >= REPEAT_COOLDOWN_MS) {
        events.push(ev());
        sent();
        st.a = cur;
      } // else: deferred, `a` stays below so the next check tries again
    } else if (TIER_RANK[cur] === TIER_RANK[a]) {
      if (cur !== "liquidated" && d !== null && typeof p?.d === "number" && d <= p.d / 2 && since >= WORSE_COOLDOWN_MS) {
        events.push(ev({ worse: true }));
        sent();
      }
    } else st.a = cur; // improved below the last alerted tier: re-arm the higher tiers
    next[it.id] = st;
  }
  // Positions that disappeared (closed, or liquidated and gone) are dropped silently.
  return { events, next, undo };
}

/** Same state? (The worker writes it back only when it changed.) */
export const sameState = (a: TierState, b: TierState) => JSON.stringify(a) === JSON.stringify(b);

const pctText = (f: number) => `${Math.round(f * 1000) / 10}%`;
/** Short heading of an alert in the tab (banner and browser notification): "Danger", "Imminent (closer)", "Recovered". */
export function tierHeading(e: Pick<AlertEvent, "kind" | "tier" | "worse">): string {
  if (e.kind === "recovered") return "Recovered";
  return `${TIER_NAME[e.tier === "safe" ? "watch" : e.tier]}${e.worse ? " (closer)" : ""}`;
}
/** The line a tier starts at, for "Danger below 5%". */
export function tierLine(e: Pick<AlertEvent, "tier" | "line">): number | null {
  const l = linesFor(e.line);
  return e.tier === "watch" ? l.watch : e.tier === "danger" ? l.danger : e.tier === "imminent" ? l.imminent : null;
}
/** Browser notification of a tab alert. */
export function tabNotification(e: AlertEvent): { title: string; body: string } {
  const metric = e.metric === "buffer" ? "Health buffer" : e.metric === "sol" ? "SOL move to liquidation" : "Distance to liquidation";
  const dist = (f: number) => `${(f * 100).toFixed(1)}%`;
  if (e.kind === "recovered") return { title: `Back above ${pctText(e.line)}: ${e.label}`, body: `${metric}: ${dist(e.distance ?? 0)}.` };
  const title = `${e.tier === "imminent" ? "Liquidation imminent" : tierHeading(e)}${e.tier === "imminent" && e.worse ? " (closer)" : ""}: ${e.label}`;
  if (e.distance === null) return { title, body: "At or past its liquidation price." };
  const at = tierLine(e);
  return { title, body: `${metric}: ${dist(e.distance)}${at !== null ? ` (${TIER_NAME[e.tier]} below ${pctText(at)})` : ""}.` };
}

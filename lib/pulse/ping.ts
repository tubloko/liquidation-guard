// Owner ping: one Telegram message to the owner's chat (FEEDBACK_CHAT_ID) when the market pulse turns Hot, so he
// knows it is time to comment and post. Never sent to alert subscribers. Off unless PULSE_PING=on.
// Rules (stepPing; tested in test/pulse.test.ts):
//   - fires when the level is Hot, the ping is armed and the cool-down since the last ping has passed;
//   - after a ping it is disarmed; it re-arms once the level has stayed below Hot (Calm or Active) for REARM_MS,
//     so one hot episode that flickers Hot → Active → Hot sends one message;
//   - while disarmed, a bigger wave still gets one more message: severity (lib/pulse/model.ts) at least ESCALATE_X
//     times the last ping's, and at least ESCALATE_MIN_MS after it (a crash after an earlier, smaller hot hour);
//   - no data (level null) changes nothing;
//   - a failed send keeps the previous state (tried again at the next run).
import { escapeHtml } from "../feedback/feedback";
import { fmtPrice } from "../format";
import { pulseLinks } from "./links";
import { LEVEL_NAME, pctSigned, severity, usdShort, type Pulse, type PulseLevel } from "./model";

export const PING_KEY = "pulse:ping:v1";
export const DEFAULT_COOLDOWN_MS = 4 * 3_600_000;
export const REARM_MS = 60 * 60_000;
export const ESCALATE_X = 2;
export const ESCALATE_MIN_MS = 60 * 60_000;

export interface PingState {
  /** Last ping sent (ms). */
  lastAt: number | null;
  armed: boolean;
  /** Since when the level has been below Hot (ms), while disarmed. */
  belowSince: number | null;
  /** Severity at the last ping. */
  lastSev: number | null;
}
export const INITIAL_PING: PingState = { lastAt: null, armed: true, belowSince: null, lastSev: null };

export function parsePingState(raw: string | null): PingState {
  try {
    const s = raw ? (JSON.parse(raw) as Partial<PingState>) : null;
    if (!s || typeof s !== "object") return { ...INITIAL_PING };
    const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
    return { lastAt: num(s.lastAt), armed: s.armed !== false, belowSince: num(s.belowSince), lastSev: num(s.lastSev) };
  } catch {
    return { ...INITIAL_PING };
  }
}

export function stepPing(prev: PingState, level: PulseLevel | null, nowMs: number, cooldownMs = DEFAULT_COOLDOWN_MS, sev = 1): { fire: boolean; bigger: boolean; next: PingState } {
  if (level === null) return { fire: false, bigger: false, next: prev };
  if (level === "hot") {
    const cooled = prev.lastAt === null || nowMs - prev.lastAt >= cooldownMs;
    const fired = { lastAt: nowMs, armed: false, belowSince: null, lastSev: sev };
    if (prev.armed && cooled) return { fire: true, bigger: false, next: fired };
    const bigger = prev.lastAt !== null && nowMs - prev.lastAt >= ESCALATE_MIN_MS && sev >= ESCALATE_X * (prev.lastSev ?? 1);
    if (bigger) return { fire: true, bigger: true, next: fired };
    return { fire: false, bigger: false, next: { ...prev, belowSince: null } };
  }
  const belowSince = prev.belowSince ?? nowMs;
  return { fire: false, bigger: false, next: { ...prev, armed: prev.armed || nowMs - belowSince >= REARM_MS, belowSince: prev.armed ? null : belowSince } };
}

/** The message (Telegram HTML; every dynamic part escaped). */
export function pingMessage(p: Pulse, site: string, bigger = false): string {
  const l = pulseLinks(p.lead, Date.parse(p.asOf), site);
  const m = p.markets.find((x) => x.symbol === p.lead);
  const wall =
    m?.wall && m.mark
      ? `${m.symbol} ${fmtPrice(m.mark)} · nearest wall ${usdShort(m.wall.usd)} ${m.wall.side}s at ${fmtPrice(m.wall.price)} (${pctSigned(m.wall.dist)})`
      : null;
  return [
    `🔥 <b>Market: ${escapeHtml(LEVEL_NAME[p.level ?? "hot"])}</b> · ${bigger ? "bigger wave" : "time to post"}`,
    escapeHtml(p.reason),
    wall && escapeHtml(wall),
    "",
    `Map: ${escapeHtml(l.map)}`,
    `Replay: ${escapeHtml(l.replay)}`,
    `Card: ${escapeHtml(l.card)}`,
  ]
    .filter((x) => x !== null && x !== undefined)
    .join("\n");
}

export interface PingEnv { enabled: boolean; cooldownMs: number }
/** PULSE_PING=on enables it; PULSE_PING_COOLDOWN_H (hours, 1–48, default 4). */
export function pingEnv(env: Record<string, string | undefined>): PingEnv {
  const h = Number(env.PULSE_PING_COOLDOWN_H);
  return { enabled: env.PULSE_PING?.trim().toLowerCase() === "on", cooldownMs: Number.isFinite(h) && h >= 1 && h <= 48 ? h * 3_600_000 : DEFAULT_COOLDOWN_MS };
}

export type PingResult = { status: "off" | "no-data" | "quiet" | "sent" | "send-failed"; level: PulseLevel | null; error?: string };

/** One run (called from the 5-min alerts worker). Fail-soft: never throws. */
export async function runPulsePing(deps: {
  env: PingEnv;
  store: { get(k: string): Promise<string | null>; set(k: string, v: string): Promise<unknown> };
  send: ((html: string) => Promise<void>) | null;
  pulse: () => Promise<Pulse>;
  site: string;
  nowMs?: number;
}): Promise<PingResult> {
  if (!deps.env.enabled || !deps.send) return { status: "off", level: null };
  try {
    const p = await deps.pulse();
    const now = deps.nowMs ?? Date.now();
    const prev = parsePingState(await deps.store.get(PING_KEY));
    const { fire, bigger, next } = stepPing(prev, p.level, now, deps.env.cooldownMs, severity(p));
    if (p.level === null) return { status: "no-data", level: null };
    if (fire) {
      try {
        await deps.send(pingMessage(p, deps.site, bigger));
      } catch (e) {
        return { status: "send-failed", level: p.level, error: String((e as Error)?.message ?? e).slice(0, 120) };
      }
    }
    if (JSON.stringify(next) !== JSON.stringify(prev)) await deps.store.set(PING_KEY, JSON.stringify(next));
    return { status: fire ? "sent" : "quiet", level: p.level };
  } catch (e) {
    return { status: "no-data", level: null, error: String((e as Error)?.message ?? e).slice(0, 120) };
  }
}

// Ask Krok caps (owner 2026-12-10): $1/day for all of Ask, Haiku only from 80 % of it, then off until 00:00 UTC;
// 1 question/day per network without login, 5/day per account; a global daily question cap for the shared store.
//
// Store keys (all expire; plan §3):
//   ask:v1:q:<identity>:<day>  questions of one identity today (SET NX EX + INCR)            TTL 2 days
//   ask:v1:all:<day>           all questions today that passed the in-memory gate            TTL 2 days
//   ask:v1:usd:<day>           micro-USD spent today, with the running questions' reservation TTL 8 days
//   ask:v1:log:<day>           the day's question log, one JSON entry per question            TTL ASK logDays
// Round trip 1 (before the model): 6 commands; the worst case of a Sonnet answer is reserved (INCRBY) so concurrent
// questions see each other. Round trip 2 (after): the reservation is replaced by the real cost (1 INCRBY), the log
// entry is appended (RPUSH + EXPIRE): 9 commands per answered question, 9 per question refused by the store's counters.
// Floods are refused in memory first (AskMemory): 0 commands.
// The identity is already a salted hash that changes every day (lib/ask/identity.ts): the store never sees an IP,
// an e-mail or a wallet.
import { TokenBucket } from "../rpc/edgeGuard";
import type { AskConfig, ModelKey } from "./config";
import { worstMicros } from "./pricing";
import type { AskStore, Cmd } from "./store";

const DAY_MS = 86_400_000;
export const dayId = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const nextMidnight = (ms: number) => Math.floor(ms / DAY_MS) * DAY_MS + DAY_MS;
export const qKey = (identity: string, day: string) => `ask:v1:q:${identity}:${day}`;
export const allKey = (day: string) => `ask:v1:all:${day}`;
export const usdKey = (day: string) => `ask:v1:usd:${day}`;
export const logKey = (day: string) => `ask:v1:log:${day}`;
const COUNTER_TTL_S = 2 * 86_400;
const USD_TTL_S = 8 * 86_400;

export interface Identity {
  kind: "anon" | "user";
  /** Salted hash, per day (never the IP or the e-mail). */
  key: string;
}

export type Precheck =
  | { ok: true; model: ModelKey; web: boolean; reserved: number; spentBefore: number; n: number; left: number }
  | { ok: false; code: "quota" | "off" | "busy"; reserved: number; left: number; why: "quota" | "budget" | "global" };

export const limitOf = (id: Identity, c: AskConfig) => (id.kind === "user" ? c.userPerDay : c.anonPerDay);

/**
 * Round trip 1. `want`: the router's choice (lib/ask/router.ts); `force`: the eval's fixed model. The reservation is
 * the worst case of the wanted route on Sonnet. From `degradeAt` of the cap (or ASK_MODEL=haiku) only Haiku answers,
 * and web tools go with Sonnet only.
 */
export async function precheck(store: AskStore, id: Identity, now: number, c: AskConfig, want: { model: ModelKey; web: boolean } = { model: "sonnet", web: false }, force?: ModelKey): Promise<Precheck> {
  const day = dayId(now);
  const reserve = worstMicros("sonnet", c.maxIterations, c.maxTokens, want.web);
  const q = qKey(id.key, day), all = allKey(day), usd = usdKey(day);
  const r = await store.pipeline([
    ["SET", q, "0", "EX", COUNTER_TTL_S, "NX"],
    ["INCR", q],
    ["SET", all, "0", "EX", COUNTER_TTL_S, "NX"],
    ["INCR", all],
    ["SET", usd, "0", "EX", USD_TTL_S, "NX"],
    ["INCRBY", usd, reserve],
  ]);
  const n = Number(r[1]), g = Number(r[3]), after = Number(r[5]);
  if (![n, g, after].every(Number.isFinite)) throw new Error("store answered no counters");
  const limit = limitOf(id, c);
  const left = Math.max(0, limit - n);
  if (n > limit) return { ok: false, code: "quota", reserved: reserve, left, why: "quota" };
  if (g > c.globalPerDay) return { ok: false, code: "busy", reserved: reserve, left, why: "global" };
  const spentBefore = after - reserve;
  const model: ModelKey = force ?? (c.model === "haiku" || spentBefore >= c.degradeAt * c.dailyMicros ? "haiku" : want.model);
  const web = want.web && model === "sonnet";
  if (spentBefore + worstMicros(model, c.maxIterations, c.maxTokens, web) > c.dailyMicros) return { ok: false, code: "off", reserved: reserve, left, why: "budget" };
  return { ok: true, model, web, reserved: reserve, spentBefore, n, left };
}

/**
 * Round trip 2: the reservation becomes the real cost, the log entry is kept. `refund`: the question did not use the
 * identity's quota (store or model error). `closeDay`: Anthropic's spend limit was hit, so today's counter is pushed
 * past the cap (Ask shows the same "off" state as a spent day; the next day one question probes again).
 */
export async function settle(
  store: AskStore,
  o: { id: Identity; now: number; reserved: number; cost: number; entry: string; logDays: number; refund?: boolean; closeDay?: number },
): Promise<void> {
  const day = dayId(o.now);
  const cmds: Cmd[] = [];
  const delta = o.cost - o.reserved + (o.closeDay ?? 0);
  if (delta !== 0) cmds.push(["INCRBY", usdKey(day), delta]);
  if (o.refund) cmds.push(["DECR", qKey(o.id.key, day)]);
  cmds.push(["RPUSH", logKey(day), o.entry], ["EXPIRE", logKey(day), o.logDays * 86_400]);
  await store.pipeline(cmds);
}

/**
 * Per-instance gates in front of the store (plan §3 step 1): a token bucket per network and one for the instance, the
 * identities that used up today's questions, and a short hold after the store said the day is closed or busy. A
 * refused flood costs no store command.
 */
export class AskMemory {
  readonly perNetwork = new TokenBucket(6, 6 / 3600, 5000);
  readonly instance = new TokenBucket(30, 0.5, 1);
  private used = new Map<string, number>();
  private hold: { code: "off" | "busy"; until: number } | null = null;

  /** null = go on; otherwise the code to answer with. */
  check(network: string, id: Identity, now: number): "flood" | "quota" | "off" | "busy" | null {
    if (this.hold && this.hold.until > now) return this.hold.code;
    if (this.perNetwork.take(network, 1, now) || this.instance.take("all", 1, now)) return "flood";
    const u = this.used.get(id.key);
    if (u !== undefined && u > now) return "quota";
    return null;
  }
  markUsed(id: Identity, now: number) {
    if (this.used.size > 20_000) for (const [k, v] of this.used) if (v <= now) this.used.delete(k);
    this.used.set(id.key, nextMidnight(now));
  }
  /** Busy (global cap) or off (budget): hold for 5 minutes (a reservation may be released sooner); spend limit: till midnight. */
  close(code: "off" | "busy", now: number, untilMidnight = false) {
    this.hold = { code, until: untilMidnight ? nextMidnight(now) : Math.min(now + 5 * 60_000, nextMidnight(now)) };
  }
}

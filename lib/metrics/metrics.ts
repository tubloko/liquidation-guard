// Usage counts on the server: the beacon handler (POST /api/m) and the owner's stats (GET /api/stats). All I/O goes
// through MetricsStore (one Upstash REST pipeline per call; an in-memory fake in tests), so it is unit-tested.
//
// What is stored (and nothing else), all in Redis, every key expiring after RETENTION_S (70 days):
//   m:v1:d:<YYYY-MM-DD>          hash: page views per route bucket ("pv:/map") and action steps ("act:kamino.sign")
//   m:v1:hd:<YYYY-MM-DD>         HyperLogLog of the wallets viewed that day
//   m:v1:hw:<YYYY-Www>[:<venue>] HyperLogLog of the wallets viewed that ISO week (per venue the wallet has positions on)
//   m:v1:salt:<YYYY-Www>         the week's random salt (32 bytes), expiring 9 days after it is created
//   m:v1:rl:<ip hash>:<hour>     per-network beacon counter (one hour), m:v1:rl:all:<hour> the global one
// A wallet enters the HyperLogLogs as HMAC-SHA256(week salt, address), truncated to 128 bits. A HyperLogLog keeps
// only register maxima, not its members, so the address can be neither listed nor read back; the salt is random per
// ISO week and deleted after it, so the same wallet cannot be matched across weeks. The network counter uses
// sha256(week salt + IP, IPv6 per /64). Never stored or logged: wallet addresses, IP addresses, user agents, cookies.
import { createHash, createHmac, randomBytes } from "node:crypto";
import { ipSubject } from "@/lib/waitlist/waitlist";
import { safeEqual } from "@/lib/alerts/telegram";
import {
  ACTION_STEPS, ACTION_VENUES, parseBeacon, ROUTE_BUCKETS, WALLET_VENUES,
  type ActionStep, type ActionVenue, type RouteBucket, type WalletVenue,
} from "./shared";

export const RETENTION_S = 70 * 86_400; // 10 weeks: the stats show 8
export const SALT_TTL_S = 9 * 86_400; // a week + 2 days of margin, then the salt is gone
export const RATE_WINDOW_S = 3600;
export const RATE_LIMIT = 120; // beacons per network per hour (a busy session sends a few dozen)
export const GLOBAL_LIMIT = 1500; // beacons per hour from everyone: caps the store commands an abuser can spend
export const WEEKS = 8;

export type Cmd = (string | number)[];
/** One round trip of Redis commands; results in order. Throws when the store fails or answers an error. */
export interface MetricsStore {
  pipeline(cmds: Cmd[]): Promise<unknown[]>;
}

// ---- calendar (UTC) ----------------------------------------------------------------------------------------------
const DAY_MS = 86_400_000;
export const dayId = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** Monday 00:00 UTC of the ISO week containing `ms`. */
export const weekStart = (ms: number) => {
  const d = Math.floor(ms / DAY_MS) * DAY_MS;
  return d - ((new Date(d).getUTCDay() + 6) % 7) * DAY_MS;
};
/** ISO-8601 week id, e.g. "2026-W50" (the year is the ISO week-numbering year). */
export function isoWeek(ms: number): string {
  const thursday = weekStart(ms) + 3 * DAY_MS;
  const y = new Date(thursday).getUTCFullYear();
  const n = Math.floor((thursday - Date.UTC(y, 0, 1)) / (7 * DAY_MS)) + 1;
  return `${y}-W${String(n).padStart(2, "0")}`;
}

// ---- keys --------------------------------------------------------------------------------------------------------
export const dayKey = (day: string) => `m:v1:d:${day}`;
export const dayWalletsKey = (day: string) => `m:v1:hd:${day}`;
export const weekWalletsKey = (week: string, venue?: WalletVenue) => `m:v1:hw:${week}${venue ? `:${venue}` : ""}`;
export const saltKey = (week: string) => `m:v1:salt:${week}`;
const hourOf = (ms: number) => Math.floor(ms / (RATE_WINDOW_S * 1000));
export const rateKey = (ipHash: string, ms: number) => `m:v1:rl:${ipHash}:${hourOf(ms)}`;
export const globalRateKey = (ms: number) => `m:v1:rl:all:${hourOf(ms)}`;

/** The member a wallet is counted as: HMAC-SHA256(week salt, address), 32 hex characters. */
export const walletMember = (weekSalt: string, address: string) => createHmac("sha256", weekSalt).update(address).digest("hex").slice(0, 32);
export const networkHash = (weekSalt: string, ip: string) => createHash("sha256").update(`${weekSalt}\n${ipSubject(ip)}`).digest("hex").slice(0, 32);

/** The week's salt: created once (SET NX, random), cached per instance. */
export async function weekSalt(store: MetricsStore, week: string, cache?: Map<string, string>): Promise<string> {
  const hit = cache?.get(week);
  if (hit) return hit;
  const [, got] = await store.pipeline([["SET", saltKey(week), randomBytes(32).toString("hex"), "NX", "EX", SALT_TTL_S], ["GET", saltKey(week)]]);
  if (typeof got !== "string" || !/^[0-9a-f]{64}$/.test(got)) throw new Error("metrics salt unavailable");
  if (cache) {
    cache.clear(); // only the current week is ever needed
    cache.set(week, got);
  }
  return got;
}

export interface BeaconResult { status: number; counted: boolean }
export interface Limits { perIp: number; global: number }

/**
 * One beacon. `optOut` (Do Not Track or Global Privacy Control sent): nothing is counted. Invalid body: 400.
 * Per-network window exceeded: 429; global window exceeded: 503. Otherwise the counters are written: 204.
 */
export async function handleBeacon(
  body: unknown,
  ctx: { store: MetricsStore; ip: string; now: number; optOut?: boolean; limits?: Partial<Limits>; saltCache?: Map<string, string> },
): Promise<BeaconResult> {
  if (ctx.optOut) return { status: 204, counted: false };
  const b = parseBeacon(body);
  if (!b) return { status: 400, counted: false };
  const lim = { perIp: RATE_LIMIT, global: GLOBAL_LIMIT, ...ctx.limits };
  const week = isoWeek(ctx.now);
  const salt = await weekSalt(ctx.store, week, ctx.saltCache);
  const ip = rateKey(networkHash(salt, ctx.ip), ctx.now);
  const all = globalRateKey(ctx.now);
  const r = await ctx.store.pipeline([["INCR", ip], ["EXPIRE", ip, RATE_WINDOW_S], ["INCR", all], ["EXPIRE", all, RATE_WINDOW_S]]);
  if (Number(r[0]) > lim.perIp) return { status: 429, counted: false };
  if (Number(r[2]) > lim.global) return { status: 503, counted: false };
  const day = dayId(ctx.now);
  const cmds: Cmd[] = [];
  if (b.e === "pv" || b.e === "act") {
    cmds.push(["HINCRBY", dayKey(day), b.e === "pv" ? `pv:${b.r}` : `act:${b.n}`, 1], ["EXPIRE", dayKey(day), RETENTION_S]);
  } else {
    const members = b.w.map((x) => walletMember(salt, x.a));
    const add = (key: string, m: string[]) => m.length && cmds.push(["PFADD", key, ...m], ["EXPIRE", key, RETENTION_S]);
    add(dayWalletsKey(day), members);
    add(weekWalletsKey(week), members);
    for (const v of WALLET_VENUES) add(weekWalletsKey(week, v), b.w.flatMap((x, i) => (x.v?.includes(v) ? [members[i]] : [])));
  }
  await ctx.store.pipeline(cmds);
  return { status: 204, counted: true };
}

// ---- stats -------------------------------------------------------------------------------------------------------
export type Actions = Record<ActionVenue, Record<ActionStep, number>>;
export interface DayStats { date: string; walletsViewed: number; pageViews: number }
export interface WeekStats {
  week: string;
  from: string;
  to: string;
  /** The week is still running. */
  partial: boolean;
  walletsViewed: number;
  walletsByVenue: Record<WalletVenue, number>;
  pageViews: { total: number; byRoute: Record<RouteBucket, number> };
  actions: Actions;
  days: DayStats[];
}
export interface Stats {
  version: 1;
  generatedAt: string;
  note: string;
  thisWeek: WeekStats;
  lastWeek: WeekStats;
  /** Oldest first, this week last, without the per-day rows. */
  weeks: Omit<WeekStats, "days">[];
  alertSubscribers: { subscriptions: number; chats: number } | null;
  waitlist: { entries: number } | null;
  gate: { by: string; weeklyActiveWallets: { target: number; lastWeek: number; thisWeek: number }; alertChats: { target: number; now: number | null } };
}

const zeroBy = <K extends string>(keys: readonly K[]) => Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>;
const hashOf = (raw: unknown): Record<string, number> => {
  const out: Record<string, number> = {};
  if (Array.isArray(raw)) for (let i = 0; i + 1 < raw.length; i += 2) out[String(raw[i])] = Number(raw[i + 1]) || 0;
  else if (raw && typeof raw === "object") for (const [k, v] of Object.entries(raw)) out[k] = Number(v) || 0;
  return out;
};

/** This week, last week and the 8-week series, in one pipeline. */
export async function buildStats(
  store: MetricsStore,
  now: number,
  extra: { alertSubscribers?: Stats["alertSubscribers"]; waitlist?: Stats["waitlist"] } = {},
): Promise<Stats> {
  const today = Math.floor(now / DAY_MS) * DAY_MS;
  const plan = Array.from({ length: WEEKS }, (_, i) => {
    const start = weekStart(now) - (WEEKS - 1 - i) * 7 * DAY_MS;
    const days = Array.from({ length: 7 }, (_, d) => start + d * DAY_MS).filter((t) => t <= today);
    return { week: isoWeek(start), start, days };
  });
  const cmds: Cmd[] = [];
  for (const w of plan) {
    cmds.push(["PFCOUNT", weekWalletsKey(w.week)]);
    for (const v of WALLET_VENUES) cmds.push(["PFCOUNT", weekWalletsKey(w.week, v)]);
    for (const d of w.days) cmds.push(["HGETALL", dayKey(dayId(d))], ["PFCOUNT", dayWalletsKey(dayId(d))]);
  }
  const res = await store.pipeline(cmds);
  let i = 0;
  const weeks: WeekStats[] = plan.map((w) => {
    const walletsViewed = Number(res[i++]) || 0;
    const walletsByVenue = zeroBy(WALLET_VENUES);
    for (const v of WALLET_VENUES) walletsByVenue[v] = Number(res[i++]) || 0;
    const byRoute = zeroBy(ROUTE_BUCKETS);
    const actions = Object.fromEntries(ACTION_VENUES.map((v) => [v, zeroBy(ACTION_STEPS)])) as Actions;
    const days: DayStats[] = [];
    for (const d of w.days) {
      const h = hashOf(res[i++]);
      const dw = Number(res[i++]) || 0;
      let pv = 0;
      for (const [k, n] of Object.entries(h)) {
        if (k.startsWith("pv:")) {
          const r = k.slice(3) as RouteBucket;
          if (r in byRoute) (byRoute[r] += n), (pv += n);
        } else if (k.startsWith("act:")) {
          const [v, s] = k.slice(4).split(".") as [ActionVenue, ActionStep];
          if (actions[v] && s in actions[v]) actions[v][s] += n;
        }
      }
      days.push({ date: dayId(d), walletsViewed: dw, pageViews: pv });
    }
    const total = Object.values(byRoute).reduce((a, b) => a + b, 0);
    return {
      week: w.week, from: dayId(w.start), to: dayId(w.start + 6 * DAY_MS), partial: w.start + 7 * DAY_MS > now,
      walletsViewed, walletsByVenue, pageViews: { total, byRoute }, actions, days,
    };
  });
  const thisWeek = weeks[WEEKS - 1];
  const lastWeek = weeks[WEEKS - 2];
  const subs = extra.alertSubscribers ?? null;
  return {
    version: 1,
    generatedAt: new Date(now).toISOString(),
    note: "UTC, ISO weeks (Monday start). Wallet counts are HyperLogLog estimates (about 1% error), unique per day or week; a week's salt is not shared with any other week.",
    thisWeek,
    lastWeek,
    weeks: weeks.map(({ days: _days, ...w }) => w),
    alertSubscribers: subs,
    waitlist: extra.waitlist ?? null,
    gate: {
      by: "2027-01-31",
      weeklyActiveWallets: { target: 100, lastWeek: lastWeek.walletsViewed, thisWeek: thisWeek.walletsViewed },
      alertChats: { target: 50, now: subs ? subs.chats : null },
    },
  };
}

/** Telegram alert subscriptions ("subs" set of "<chat id>:<wallet>" in the alerts store): count and distinct chats. */
export async function alertSubscribers(store: MetricsStore): Promise<{ subscriptions: number; chats: number }> {
  const [members] = await store.pipeline([["SMEMBERS", "subs"]]);
  const list = Array.isArray(members) ? members.map(String) : [];
  return { subscriptions: list.length, chats: new Set(list.map((m) => m.split(":")[0])).size };
}
/** Pro-alerts waitlist entries (lib/waitlist: the index sorted set). */
export async function waitlistEntries(store: MetricsStore): Promise<{ entries: number }> {
  const [n] = await store.pipeline([["ZCARD", "wl:v1:index"]]);
  return { entries: Number(n) || 0 };
}

// ---- env + adapter -----------------------------------------------------------------------------------------------
export interface RedisEnv { url: string; token: string }
/**
 * Where the counters live, or null (metrics off: the beacon answers 204 and counts nothing). METRICS_REDIS_REST_URL /
 * _TOKEN (a database of its own, recommended) win; then the waitlist's own database (WAITLIST_REDIS_REST_*). Never the
 * Telegram alerts' database (UPSTASH_REDIS_REST_*) by default: on a free plan, beacon traffic could use up the quota
 * the alerts need. To share it anyway, set METRICS_REDIS_REST_* to it on purpose.
 */
export function metricsEnv(env: Record<string, string | undefined>): (RedisEnv & { dedicated: boolean }) | null {
  const pick = (u?: string, t?: string) => {
    const url = u?.trim().replace(/\/+$/, "");
    const token = t?.trim();
    return url && token && /^https:\/\//.test(url) ? { url, token } : null;
  };
  const own = pick(env.METRICS_REDIS_REST_URL, env.METRICS_REDIS_REST_TOKEN);
  if (own) return { ...own, dedicated: true };
  const wl = pick(env.WAITLIST_REDIS_REST_URL, env.WAITLIST_REDIS_REST_TOKEN);
  return wl ? { ...wl, dedicated: false } : null;
}
/** The Telegram alerts' database (where the subscriptions are), or null. */
export function alertsRedisEnv(env: Record<string, string | undefined>): RedisEnv | null {
  const url = env.UPSTASH_REDIS_REST_URL?.trim().replace(/\/+$/, "");
  const token = env.UPSTASH_REDIS_REST_TOKEN?.trim();
  return url && token && /^https:\/\//.test(url) ? { url, token } : null;
}
/** STATS_TOKEN when it is long enough to be a secret (≥ 24 characters); otherwise /api/stats is off (404). */
export function statsToken(env: Record<string, string | undefined>): string | null {
  const t = env.STATS_TOKEN?.trim();
  return t && t.length >= 24 ? t : null;
}
/** True when the browser asks not to be tracked: "DNT: 1" or "Sec-GPC: 1". */
export const optedOut = (h: Headers) => h.get("dnt")?.trim() === "1" || h.get("sec-gpc")?.trim() === "1";
/** Bearer check in constant time. */
export const authorized = (header: string | null, token: string) => !!header && /^Bearer /.test(header) && safeEqual(header.slice(7).trim(), token);

/** Upstash Redis REST: the commands go to /pipeline in one request. Any per-command error throws. */
export function upstashMetricsStore(url: string, token: string, fetchImpl: typeof fetch = fetch): MetricsStore {
  const base = url.replace(/\/+$/, "");
  return {
    async pipeline(cmds) {
      if (!cmds.length) return [];
      const r = await fetchImpl(`${base}/pipeline`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(cmds),
        signal: AbortSignal.timeout(4000),
      });
      if (!r.ok) throw new Error(`store HTTP ${r.status}`);
      const j = (await r.json()) as { result?: unknown; error?: string }[];
      if (!Array.isArray(j) || j.length !== cmds.length || j.some((x) => !x || x.error !== undefined)) throw new Error("store error");
      return j.map((x) => x.result);
    },
  };
}

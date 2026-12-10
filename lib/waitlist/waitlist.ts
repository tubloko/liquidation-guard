// "Pro alerts (coming soon)" waitlist: validation, honeypot, consent, rate limits, caps, retention, storage. All I/O is
// injected (store, hashing salt, clock) so it is unit-tested with fakes; app/api/waitlist/route.ts wires the Upstash
// adapter. Enabled only when a Redis REST URL + token are set (WAITLIST_REDIS_REST_* recommended: a database of its
// own, so sign-up spam can never use up the Telegram alerts' Upstash quota; UPSTASH_REDIS_REST_* as the fallback);
// otherwise the API answers 404 and the page shows the block without a form. No billing, no tracking.
//
// Stored per sign-up (key wl:v1:<sha256 of the normalised contact>, expiring after RETENTION_S = 12 months): the
// contact, its kind, the consent time, the consent text version and the page it came from. Index: a sorted set of
// those ids scored by consent time, pruned of entries past retention before it is counted. Never stored: IP address,
// user agent, cookies.
// Limits: a fixed one-hour window per sha256(salt + IP) (IPv6: per /64 network), a global hourly window over all
// requests (503 when exceeded) and a total cap on entries (503 for new sign-ups when reached).
import { createHash } from "node:crypto";

import { parseContact, type Contact } from "./contact";
export { CONSENT_TEXT, CONSENT_VERSION, CONTACT_ERROR, DELETED, HONEYPOT_FIELD, JOINED, parseContact, type Contact, type ContactKind } from "./contact";
import { CONSENT_VERSION, CONTACT_ERROR, DELETED, HONEYPOT_FIELD, JOINED } from "./contact";

export const RATE_LIMIT = 3; // join + delete requests per IP hash (IPv6: per /64) per window (owner 2026-12-10: lower)
export const RATE_WINDOW_S = 3600;
export const GLOBAL_RATE_LIMIT = 100; // join + delete requests per window from all networks together (owner 2026-12-10: lower)
export const MAX_ENTRIES = 20_000; // total sign-ups kept; new ones are refused (503) above it
export const RETENTION_S = 31_536_000; // 365 days: every entry expires on its own (SET ... EX)
export const MAX_BODY_BYTES = 2048;

export const contactId = (c: Contact) => createHash("sha256").update(`${c.kind}:${c.value}`).digest("hex");
export const ipKey = (ip: string, salt: string) => createHash("sha256").update(`${salt}\n${ip}`).digest("hex").slice(0, 32);

/**
 * The part of a client address that the rate limits count: an IPv4 address as is (also when written IPv4-mapped,
 * ::ffff:a.b.c.d), an IPv6 address by its /64 network (one subscriber usually holds a whole /64, so per-address limits
 * would be free to rotate around). Anything unparseable is used as given.
 */
export function ipSubject(raw: string): string {
  let s = raw.trim().toLowerCase();
  if (s.startsWith("[")) {
    const e = s.indexOf("]");
    s = s.slice(1, e > 0 ? e : undefined);
  }
  const zone = s.indexOf("%");
  if (zone >= 0) s = s.slice(0, zone);
  if (!s.includes(":")) return s;
  const g = expandIpv6(s);
  if (!g) return s;
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`;
  return `${g.slice(0, 4).map((x) => x.toString(16)).join(":")}::/64`;
}

/** The 8 groups of an IPv6 address ("::" and a trailing dotted IPv4 expanded), or null when it is not one. */
function expandIpv6(s: string): number[] | null {
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const part = (h: string) => (h ? h.split(":") : []);
  const head = part(halves[0]);
  const tail = halves.length === 2 ? part(halves[1]) : [];
  const last = halves.length === 2 ? tail : head;
  const m = last.length ? /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(last[last.length - 1]) : null;
  if (m) {
    const [a, b, c, d] = m.slice(1).map(Number);
    if ([a, b, c, d].some((x) => x > 255)) return null;
    last.splice(-1, 1, ((a << 8) | b).toString(16), ((c << 8) | d).toString(16));
  }
  const fill = 8 - head.length - tail.length;
  if (halves.length === 2 ? fill < 1 : fill !== 0) return null;
  const groups = [...head, ...Array<string>(fill).fill("0"), ...tail];
  if (!groups.every((x) => /^[0-9a-f]{1,4}$/.test(x))) return null;
  return groups.map((x) => parseInt(x, 16));
}

export interface WaitlistStore {
  /** Sets a key that expires after `ttlSeconds`. */
  setEx(key: string, value: string, ttlSeconds: number): Promise<void>;
  del(key: string): Promise<void>;
  zadd(key: string, score: number, member: string): Promise<void>;
  zrem(key: string, member: string): Promise<void>;
  /** Removes members scored below `minScore`. */
  zpruneBelow(key: string, minScore: number): Promise<void>;
  zcard(key: string): Promise<number>;
  /**
   * Fixed-window counter: the first hit creates the key WITH its `ttlSeconds` expiry in the same atomic step (Upstash:
   * one MULTI/EXEC of SET NX EX + INCR), so no counter can be left without an expiry. Returns the new value.
   */
  incrWindow(key: string, ttlSeconds: number): Promise<number>;
}

export const entryKey = (id: string) => `wl:v1:${id}`;
/** Sorted set: contact id -> consent time (ms). */
export const INDEX_KEY = "wl:v1:index";
export const GLOBAL_RATE_KEY = "wl:rl:all";

export interface Limits { perIp: number; global: number; maxEntries: number }
export const DEFAULT_LIMITS: Limits = { perIp: RATE_LIMIT, global: GLOBAL_RATE_LIMIT, maxEntries: MAX_ENTRIES };

export interface Result { status: number; body: Record<string, unknown> }
const ok = (message: string): Result => ({ status: 200, body: { ok: true, message } });
const bad = (status: number, error: string): Result => ({ status, body: { ok: false, error } });
export const BUSY = "The list is busy right now. Try again in an hour.";
export const FULL = "The waitlist is full for now. Try again later.";

/**
 * POST body: { action: "join" | "delete", contact, consent (join), <HONEYPOT_FIELD> (must be empty), page? }.
 * Join and delete answer the same way whether or not the contact was already listed (no membership oracle).
 */
export async function handleWaitlist(
  body: unknown,
  ctx: { store: WaitlistStore; ipHash: string; now: number; limits?: Partial<Limits> },
): Promise<Result> {
  const lim = { ...DEFAULT_LIMITS, ...ctx.limits };
  if (!body || typeof body !== "object") return bad(400, "Invalid request.");
  const b = body as Record<string, unknown>;
  const action = b.action === "delete" ? "delete" : b.action === "join" || b.action === undefined ? "join" : null;
  if (!action) return bad(400, "Invalid request.");
  // Honeypot: a hidden field people never fill. Bots get the normal answer and nothing is stored or counted.
  const hp = b[HONEYPOT_FIELD];
  if (typeof hp === "string" && hp.trim() !== "") return ok(action === "join" ? JOINED : DELETED);
  const contact = parseContact(b.contact);
  if (!contact) return bad(400, CONTACT_ERROR);
  if (action === "join" && b.consent !== true) return bad(400, "Please tick the consent box: we only store your contact with your consent.");
  const n = await ctx.store.incrWindow(`wl:rl:${ctx.ipHash}`, RATE_WINDOW_S);
  if (n > lim.perIp) return { status: 429, body: { ok: false, error: "Too many requests from this network. Try again in an hour." } };
  const g = await ctx.store.incrWindow(GLOBAL_RATE_KEY, RATE_WINDOW_S);
  if (g > lim.global) return bad(503, BUSY);
  const id = contactId(contact);
  if (action === "delete") {
    await ctx.store.del(entryKey(id));
    await ctx.store.zrem(INDEX_KEY, id);
    return ok(DELETED);
  }
  // Entries past retention have expired on their own; drop them from the index before counting.
  await ctx.store.zpruneBelow(INDEX_KEY, ctx.now - RETENTION_S * 1000);
  if ((await ctx.store.zcard(INDEX_KEY)) >= lim.maxEntries) return bad(503, FULL);
  const page = typeof b.page === "string" && /^\/[A-Za-z0-9/_-]{0,40}$/.test(b.page) ? b.page : "/";
  const entry = { kind: contact.kind, contact: contact.value, consentAt: new Date(ctx.now).toISOString(), consentVersion: CONSENT_VERSION, page };
  await ctx.store.setEx(entryKey(id), JSON.stringify(entry), RETENTION_S);
  await ctx.store.zadd(INDEX_KEY, ctx.now, id);
  return ok(JOINED);
}

export interface WaitlistEnv { redisUrl: string; redisToken: string; salt: string; dedicated: boolean }
/**
 * The waitlist's Redis REST URL + token, or null (the waitlist is disabled). WAITLIST_REDIS_REST_URL / _TOKEN (a
 * database of its own) win; UPSTASH_REDIS_REST_URL / _TOKEN (shared with the Telegram alerts) are the fallback.
 * WAITLIST_SALT is optional (default: derived from the token).
 */
export function waitlistEnv(env: Record<string, string | undefined>): WaitlistEnv | null {
  const own = env.WAITLIST_REDIS_REST_URL?.trim() && env.WAITLIST_REDIS_REST_TOKEN?.trim();
  const redisUrl = (own ? env.WAITLIST_REDIS_REST_URL : env.UPSTASH_REDIS_REST_URL)?.trim().replace(/\/+$/, "");
  const redisToken = (own ? env.WAITLIST_REDIS_REST_TOKEN : env.UPSTASH_REDIS_REST_TOKEN)?.trim();
  if (!redisUrl || !redisToken || !/^https:\/\//.test(redisUrl)) return null;
  const salt = env.WAITLIST_SALT?.trim() || createHash("sha256").update(`waitlist-salt\n${redisToken}`).digest("hex");
  return { redisUrl, redisToken, salt, dedicated: !!own };
}

/** Upstash Redis REST adapter (fetch only; no SDK). Commands go to the root URL, transactions to /multi-exec. */
export function upstashWaitlistStore(url: string, token: string, fetchImpl: typeof fetch = fetch): WaitlistStore {
  const base = url.replace(/\/+$/, "");
  const post = async (path: string, body: unknown) => {
    const r = await fetchImpl(base + path, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`store HTTP ${r.status}`);
    return r.json() as Promise<unknown>;
  };
  const call = async (cmd: (string | number)[]) => {
    const j = (await post("", cmd)) as { result?: unknown; error?: string };
    if (j && typeof j === "object" && "error" in j && j.error) throw new Error("store error");
    return j.result;
  };
  return {
    setEx: async (k, v, ttl) => void (await call(["SET", k, v, "EX", ttl])),
    del: async (k) => void (await call(["DEL", k])),
    zadd: async (k, score, m) => void (await call(["ZADD", k, score, m])),
    zrem: async (k, m) => void (await call(["ZREM", k, m])),
    zpruneBelow: async (k, min) => void (await call(["ZREMRANGEBYSCORE", k, "-inf", `(${min}`])),
    zcard: async (k) => Number(await call(["ZCARD", k])),
    incrWindow: async (k, ttl) => {
      const r = (await post("/multi-exec", [["SET", k, "0", "EX", ttl, "NX"], ["INCR", k]])) as { result?: unknown; error?: string }[];
      const inc = Array.isArray(r) ? r[1] : undefined;
      if (!inc || inc.error !== undefined) throw new Error("store error");
      return Number(inc.result);
    },
  };
}

// Request gate in front of the /api/rpc allow-list (packages/core/src/rpc/proxy.ts). Pure apart from the module-level limiter
// state, so it is unit-tested. Order: origin -> rate limit -> body size; only then is the body parsed.
//
// Origin: the browser sends Origin on every POST fetch; we accept the site's hosts (lib/site.mjs: the legacy Vercel
// production host AND the NEXT_PUBLIC_SITE_URL origin with its www twin, so both work during the domain move), this
// project's Vercel preview hosts, the deployment's own VERCEL_* hosts, localhost / 127.0.0.1 (dev), plus RPC_ALLOWED_ORIGINS
// (comma-separated, optional). Without Origin, Referer must match the same list. This stops other sites from using
// the endpoint from their visitors' browsers; it does not stop a script that forges headers, which the per-IP limit
// and the method/params allow-list bound.
//
// Rate limit (per IP, per Edge instance; instances do not share state, so the global ceiling is a multiple):
// token bucket, BURST tokens, refilled at REFILL_PER_S. A read costs 1, a lending discovery scan (getProgramAccounts /
// getTokenAccountsByOwner, exact shapes only) 3, simulateTransaction / sendTransaction 5.
// Default 60 burst + 2/s ≈ 120 reads/min steady per IP: the cockpit needs ~1 read per 7 wallets every 20 s plus the
// add-collateral flow, so a normal user stays far below it.
import { MAX_BODY_BYTES } from "@kroklabs/core/rpc/proxy";
import { LEGACY_SITE, siteOrigins } from "../site.mjs";

/** The legacy production host (kept accepted after the move to the custom domain). */
export const PRODUCTION_ORIGIN = LEGACY_SITE;
const PREVIEW_RE = /^https:\/\/solana-liquidation-guard(-[a-z0-9-]+)?\.vercel\.app$/;
const LOCAL_RE = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/;

export const BURST = 60;
export const REFILL_PER_S = 2;
export const TX_COST = 5;
/** Per-wallet discovery scans (lending and GMTrade, packages/core/src/rpc/lendingScans.ts): heavier for the upstream than an account read. */
export const SCAN_COST = 3;
/**
 * Scans also have a budget of their own per IP (per Edge instance), on top of the general one: SCAN_BURST at once,
 * then SCAN_REFILL_PER_S (15 per minute). A cold start of ~5 wallets (3-5 lending scans + 1 GMTrade scan each) fits
 * the burst; 20 wallets re-discovered every 5 min need ~16 scans per minute. More wallets are discovered over the
 * next refreshes: the clients queue them (lib/lending/loader.ts, lib/gmtrade/loader.ts) instead of reporting a failure.
 */
export const SCAN_BURST = 30;
export const SCAN_REFILL_PER_S = 0.25;
const SCAN_METHODS = new Set(["getProgramAccounts", "getTokenAccountsByOwner"]);
/**
 * Liquidation history reads (getSignaturesForAddress / getTransaction, packages/core/src/rpc/historyCalls.ts) have a budget of their
 * own per IP (per Edge instance), on top of the general one: one wallet's history is ~15 signature pages and up to ~110
 * transactions (lib/liqHistory/wallet.ts caps), which fits the burst; then 30 per minute.
 */
export const HISTORY_BURST = 150;
export const HISTORY_REFILL_PER_S = 0.5;
const HISTORY_CALLS = new Set(["getSignaturesForAddress", "getTransaction"]);

/** `env.NEXT_PUBLIC_SITE_URL` falls back to the build-time value (inlined by Next.js) when the runtime env lacks it. */
export function allowedOrigins(env: Record<string, string | undefined>): Set<string> {
  const out = new Set<string>(siteOrigins(env.NEXT_PUBLIC_SITE_URL ?? process.env.NEXT_PUBLIC_SITE_URL));
  for (const k of ["VERCEL_URL", "VERCEL_BRANCH_URL", "VERCEL_PROJECT_PRODUCTION_URL"]) {
    const h = env[k]?.trim();
    if (h && /^[a-z0-9.-]+$/i.test(h)) out.add(`https://${h.toLowerCase()}`);
  }
  for (const o of (env.RPC_ALLOWED_ORIGINS ?? "").split(",")) {
    const t = o.trim().replace(/\/+$/, "").toLowerCase();
    if (/^https?:\/\/[a-z0-9.:[\]-]+$/.test(t)) out.add(t);
  }
  return out;
}

export function isAllowedOrigin(origin: string, allowed: Set<string>): boolean {
  const o = origin.trim().replace(/\/+$/, "").toLowerCase();
  return allowed.has(o) || PREVIEW_RE.test(o) || LOCAL_RE.test(o);
}

/** Origin header, else the origin of Referer. null = neither present or unparseable. */
export function requestOrigin(h: Headers): string | null {
  const o = h.get("origin");
  if (o && o !== "null") return o;
  const r = h.get("referer");
  if (!r) return null;
  try {
    return new URL(r).origin;
  } catch {
    return null;
  }
}

/** First address in x-forwarded-for (set by Vercel), else x-real-ip, else "unknown" (one shared bucket). */
export function clientIp(h: Headers): string {
  const xf = h.get("x-forwarded-for")?.split(",")[0]?.trim();
  return (xf || h.get("x-real-ip")?.trim() || "unknown").slice(0, 64);
}

export class TokenBucket {
  private b = new Map<string, { tokens: number; at: number }>();
  constructor(readonly burst = BURST, readonly refillPerS = REFILL_PER_S, readonly maxKeys = 10_000) {}
  /** Takes `cost` tokens for `key`; returns 0 when allowed, else the seconds until enough tokens exist. */
  take(key: string, cost: number, nowMs: number): number {
    let s = this.b.get(key);
    if (!s) {
      if (this.b.size >= this.maxKeys) this.evict(nowMs);
      s = { tokens: this.burst, at: nowMs };
      this.b.set(key, s);
    }
    s.tokens = Math.min(this.burst, s.tokens + ((nowMs - s.at) / 1000) * this.refillPerS);
    s.at = nowMs;
    if (s.tokens >= cost) {
      s.tokens -= cost;
      return 0;
    }
    return Math.ceil((cost - s.tokens) / this.refillPerS);
  }
  private evict(nowMs: number) {
    // Drop buckets that are full again (idle long enough); if none, drop the oldest.
    for (const [k, v] of this.b) if (v.tokens + ((nowMs - v.at) / 1000) * this.refillPerS >= this.burst) this.b.delete(k);
    if (this.b.size >= this.maxKeys) this.b.delete(this.b.keys().next().value!);
  }
  get size() {
    return this.b.size;
  }
}

/** Reads at most `max` bytes of the body; returns null when it is larger (without buffering the rest). */
export async function readCapped(req: Request, max = MAX_BODY_BYTES): Promise<string | null> {
  const len = Number(req.headers.get("content-length") ?? "NaN");
  if (Number.isFinite(len) && len > max) return null;
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) {
      try {
        await reader.cancel();
      } catch {}
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) (all.set(c, o), (o += c.byteLength));
  return new TextDecoder().decode(all);
}

export type GateResult = { ok: true; raw: string } | { ok: false; status: number; message: string; headers?: Record<string, string> };

/** The method of a request body as JSON.parse reads it (escapes resolved, the same value validate() checks), or null. */
export function methodOf(raw: string): string | null {
  try {
    const j = JSON.parse(raw);
    return j && typeof j === "object" && !Array.isArray(j) && typeof j.method === "string" ? j.method : null;
  } catch {
    return null;
  }
}

/** Cost of a request for the limiter, from the parsed method (a body that does not parse costs 1 and is refused later). */
export const costOf = (raw: string) => {
  const m = methodOf(raw);
  return m === "simulateTransaction" || m === "sendTransaction" ? TX_COST : m !== null && SCAN_METHODS.has(m) ? SCAN_COST : 1;
};

/** Scan budget shared by this Edge instance's requests (the route's default). */
export const scanBucket = new TokenBucket(SCAN_BURST, SCAN_REFILL_PER_S);
/** History budget shared by this Edge instance's requests (the route's default). */
export const historyBucket = new TokenBucket(HISTORY_BURST, HISTORY_REFILL_PER_S);

export async function gate(
  req: Request,
  env: Record<string, string | undefined>,
  limiter: TokenBucket,
  nowMs = Date.now(),
  scans: TokenBucket = scanBucket,
  history: TokenBucket = historyBucket,
): Promise<GateResult> {
  const origin = requestOrigin(req.headers);
  if (!origin || !isAllowedOrigin(origin, allowedOrigins(env))) return { ok: false, status: 403, message: "origin not allowed" };
  const ip = clientIp(req.headers);
  // One token up front (cheap reject of floods before reading bodies), the rest once the method is known.
  const wait = limiter.take(ip, 1, nowMs);
  if (wait) return { ok: false, status: 429, message: "rate limit", headers: { "retry-after": String(wait) } };
  const raw = await readCapped(req);
  if (raw === null) return { ok: false, status: 413, message: "request too large" };
  const extra = costOf(raw) - 1;
  if (extra > 0) {
    const w2 = limiter.take(ip, extra, nowMs);
    if (w2) return { ok: false, status: 429, message: "rate limit", headers: { "retry-after": String(w2) } };
  }
  const m = methodOf(raw);
  if (m !== null && SCAN_METHODS.has(m)) {
    const w3 = scans.take(ip, 1, nowMs);
    if (w3) return { ok: false, status: 429, message: "scan rate limit", headers: { "retry-after": String(w3) } };
  }
  if (m !== null && HISTORY_CALLS.has(m)) {
    const w4 = history.take(ip, 1, nowMs);
    if (w4) return { ok: false, status: 429, message: "history rate limit", headers: { "retry-after": String(w4) } };
  }
  return { ok: true, raw };
}

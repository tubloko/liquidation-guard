// POST /api/m — the usage-count beacon (lib/metrics). Order: same-site origin → Do Not Track / Global Privacy Control
// (counted nothing, 204) → per-instance token bucket per network → 4 KB body cap → JSON → handleBeacon (allow-list,
// per-network and global hourly windows in Redis, then the counters). Metrics off (no Redis configured): 204, nothing
// counted. No cookies are read or set. Never logs bodies, wallet addresses or IPs.
import { createHash, randomBytes } from "node:crypto";
import { allowedOrigins, clientIp, isAllowedOrigin, readCapped, requestOrigin, TokenBucket } from "@/lib/rpc/edgeGuard";
import { ipSubject } from "@/lib/waitlist/waitlist";
import { handleBeacon, metricsEnv, optedOut, RATE_LIMIT, RATE_WINDOW_S, upstashMetricsStore } from "@/lib/metrics/metrics";
import { MAX_BODY_BYTES } from "@/lib/metrics/shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };
const empty = (status: number, headers: Record<string, string> = {}) => new Response(null, { status, headers: { ...NO_STORE, ...headers } });
// Per serverless instance, in front of the Redis windows: 40 at once, refilled at RATE_LIMIT per hour. Keyed by a hash
// with a per-instance random salt, so not even this instance's memory holds an IP address.
const bucket = new TokenBucket(40, RATE_LIMIT / RATE_WINDOW_S);
const instanceSalt = randomBytes(16).toString("hex");
const saltCache = new Map<string, string>();

export async function POST(req: Request): Promise<Response> {
  const origin = requestOrigin(req.headers);
  if (!origin || !isAllowedOrigin(origin, allowedOrigins(process.env))) return empty(403);
  if (optedOut(req.headers)) return empty(204);
  const env = metricsEnv(process.env);
  if (!env) return empty(204, { "x-metrics": "off" });
  const ip = clientIp(req.headers);
  const wait = bucket.take(createHash("sha256").update(`${instanceSalt}\n${ipSubject(ip)}`).digest("hex"), 1, Date.now());
  if (wait) return empty(429, { "retry-after": String(wait) });
  const raw = await readCapped(req, MAX_BODY_BYTES);
  if (raw === null) return empty(413);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return empty(400);
  }
  try {
    const r = await handleBeacon(body, { store: upstashMetricsStore(env.url, env.token), ip, now: Date.now(), saltCache });
    return empty(r.status);
  } catch {
    return empty(503);
  }
}

// /api/waitlist — "Pro alerts (coming soon)" sign-up list (lib/waitlist/waitlist.ts). Disabled (404) unless a Redis
// REST URL + token are set (WAITLIST_REDIS_REST_* recommended, UPSTASH_REDIS_REST_* as the fallback). Same-site origin
// only, 2 KB body cap, a per-instance token bucket in front of the per-IP-hash Upstash window (IPv6 counted per /64),
// the global hourly window and the total cap. Never logs contacts, IPs or tokens.
import { clientIp, isAllowedOrigin, allowedOrigins, readCapped, requestOrigin, TokenBucket } from "@/lib/rpc/edgeGuard";
import { handleWaitlist, ipKey, ipSubject, MAX_BODY_BYTES, upstashWaitlistStore, waitlistEnv } from "@/lib/waitlist/waitlist";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };
// Cheap first line per serverless instance: 10 requests burst, refilled at 10 per hour.
const bucket = new TokenBucket(10, 10 / 3600);

export async function GET(): Promise<Response> {
  return Response.json({ enabled: !!waitlistEnv(process.env) }, { headers: NO_STORE });
}

export async function POST(req: Request): Promise<Response> {
  const env = waitlistEnv(process.env);
  if (!env) return Response.json({ ok: false, enabled: false, error: "The waitlist is not open on this deployment." }, { status: 404, headers: NO_STORE });
  const origin = requestOrigin(req.headers);
  if (!origin || !isAllowedOrigin(origin, allowedOrigins(process.env))) return Response.json({ ok: false, error: "origin not allowed" }, { status: 403, headers: NO_STORE });
  const ip = ipSubject(clientIp(req.headers));
  const wait = bucket.take(ip, 1, Date.now());
  if (wait) return Response.json({ ok: false, error: "Too many requests. Try again later." }, { status: 429, headers: { ...NO_STORE, "retry-after": String(wait) } });
  const raw = await readCapped(req, MAX_BODY_BYTES);
  if (raw === null) return Response.json({ ok: false, error: "request too large" }, { status: 413, headers: NO_STORE });
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return Response.json({ ok: false, error: "Invalid request." }, { status: 400, headers: NO_STORE });
  }
  try {
    const r = await handleWaitlist(body, { store: upstashWaitlistStore(env.redisUrl, env.redisToken), ipHash: ipKey(ip, env.salt), now: Date.now() });
    return Response.json(r.body, { status: r.status, headers: NO_STORE });
  } catch {
    return Response.json({ ok: false, error: "The list is unavailable right now. Try again later." }, { status: 503, headers: NO_STORE });
  }
}

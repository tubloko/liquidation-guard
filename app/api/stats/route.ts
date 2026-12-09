// GET /api/stats — the owner's usage counts (lib/metrics/metrics.ts buildStats): this week, last week, 8 weeks, the
// Telegram alert subscriptions and the waitlist size. Off (404) unless STATS_TOKEN (≥ 24 characters) is set; needs
// "Authorization: Bearer <STATS_TOKEN>" (401 otherwise, compared in constant time). No public page links here.
import { clientIp, TokenBucket } from "@/lib/rpc/edgeGuard";
import {
  alertsRedisEnv, alertSubscribers, authorized, buildStats, metricsEnv, statsToken, upstashMetricsStore, waitlistEntries,
} from "@/lib/metrics/metrics";
import { waitlistEnv } from "@/lib/waitlist/waitlist";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store", "x-robots-tag": "noindex" };
// Wrong tokens: 10 tries at once per network and instance, then one per minute.
const failures = new TokenBucket(10, 1 / 60);

export async function GET(req: Request): Promise<Response> {
  const token = statsToken(process.env);
  if (!token) return Response.json({ error: "not found" }, { status: 404, headers: NO_STORE });
  const ip = clientIp(req.headers);
  if (!authorized(req.headers.get("authorization"), token)) {
    const wait = failures.take(ip, 1, Date.now());
    return Response.json({ error: "unauthorized" }, { status: wait ? 429 : 401, headers: { ...NO_STORE, "www-authenticate": "Bearer" } });
  }
  const env = metricsEnv(process.env);
  if (!env) return Response.json({ error: "metrics storage is not configured" }, { status: 503, headers: NO_STORE });
  const alerts = alertsRedisEnv(process.env);
  const wl = waitlistEnv(process.env);
  const now = Date.now();
  try {
    const [subs, waitlist] = await Promise.all([
      alerts ? alertSubscribers(upstashMetricsStore(alerts.url, alerts.token)).catch(() => null) : null,
      wl ? waitlistEntries(upstashMetricsStore(wl.redisUrl, wl.redisToken)).catch(() => null) : null,
    ]);
    const stats = await buildStats(upstashMetricsStore(env.url, env.token), now, { alertSubscribers: subs, waitlist });
    return Response.json(stats, { headers: NO_STORE });
  } catch {
    return Response.json({ error: "metrics storage unavailable" }, { status: 503, headers: NO_STORE });
  }
}

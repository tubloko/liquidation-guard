// GET /api/stats/ask?days=7 — the owner's Ask Krok view (lib/ask/stats.ts): top questions and topics, outcomes
// (refusals, quota, budget, Anthropic spend-limit stops), $ per day and per answer, the number guard, latency.
// Same gate as /api/stats: off (404) unless STATS_TOKEN (≥ 24 characters) is set; "Authorization: Bearer <STATS_TOKEN>"
// (401 otherwise, constant-time compare; wrong tries limited per network). Reads the Ask store even while Ask is off.
import { clientIp, TokenBucket } from "@/lib/rpc/edgeGuard";
import { authorized, statsToken, upstashMetricsStore } from "@/lib/metrics/metrics";
import { askRedisEnv } from "@/lib/ask/config";
import { askStats } from "@/lib/ask/stats";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store", "x-robots-tag": "noindex" };
const failures = new TokenBucket(10, 1 / 60);

export async function GET(req: Request): Promise<Response> {
  const token = statsToken(process.env);
  if (!token) return Response.json({ error: "not found" }, { status: 404, headers: NO_STORE });
  if (!authorized(req.headers.get("authorization"), token)) {
    const wait = failures.take(clientIp(req.headers), 1, Date.now());
    return Response.json({ error: "unauthorized" }, { status: wait ? 429 : 401, headers: { ...NO_STORE, "www-authenticate": "Bearer" } });
  }
  const redis = askRedisEnv(process.env);
  if (!redis) return Response.json({ error: "Ask storage is not configured" }, { status: 503, headers: NO_STORE });
  const days = Number(new URL(req.url).searchParams.get("days") ?? "7");
  try {
    return Response.json(await askStats(upstashMetricsStore(redis.url, redis.token), Date.now(), Number.isFinite(days) ? days : 7), { headers: NO_STORE });
  } catch {
    return Response.json({ error: "Ask storage unavailable" }, { status: 503, headers: NO_STORE });
  }
}

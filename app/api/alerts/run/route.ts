// GET /api/alerts/run — scheduled Telegram alert check (S1, optional), called by .github/workflows/alerts.yml with
// "Authorization: Bearer $CRON_SECRET". Disabled (404) unless all alert env vars are set.
import { runAlerts, safeEqual, telegramEnv, telegramSender, upstashStore } from "@/lib/alerts/telegram";
import { readWatched } from "@/lib/alerts/readWallet";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: Request): Promise<Response> {
  const env = telegramEnv(process.env);
  if (!env) return Response.json({ error: "telegram alerts are not configured" }, { status: 404 });
  const auth = req.headers.get("authorization") ?? "";
  if (!safeEqual(auth.replace(/^Bearer /, ""), env.cronSecret)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const r = await runAlerts({ store: upstashStore(env.redisUrl, env.redisToken), send: telegramSender(env.botToken), read: readWatched, site: process.env.NEXT_PUBLIC_SITE_URL });
  return Response.json(r);
}

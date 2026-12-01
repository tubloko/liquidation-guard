// POST /api/telegram — Telegram bot webhook (S1, optional). Disabled (404) unless all alert env vars are set.
// Verifies X-Telegram-Bot-Api-Secret-Token. Never logs tokens or message bodies.
import { handleUpdate, safeEqual, telegramEnv, telegramSender, upstashStore } from "@/lib/alerts/telegram";
import { statusText } from "@/lib/alerts/readWallet";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const env = telegramEnv(process.env);
  if (!env) return Response.json({ error: "telegram alerts are not configured" }, { status: 404 });
  if (!safeEqual(req.headers.get("x-telegram-bot-api-secret-token"), env.webhookSecret)) return Response.json({ error: "unauthorized" }, { status: 401 });
  let update: unknown;
  try {
    update = JSON.parse(await req.text());
  } catch {
    return Response.json({ ok: true });
  }
  try {
    await handleUpdate(update, { store: upstashStore(env.redisUrl, env.redisToken), send: telegramSender(env.botToken), status: statusText });
  } catch {
    // Reply 200 so Telegram does not retry forever; the user can resend the command.
  }
  return Response.json({ ok: true });
}

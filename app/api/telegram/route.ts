// POST /api/telegram — Telegram bot webhook (S1, optional). Disabled (404) unless all alert env vars are set.
// Verifies X-Telegram-Bot-Api-Secret-Token. Never logs tokens or message bodies. Plain text (not a command) in a
// private chat is forwarded to the owner as feedback when FEEDBACK_CHAT_ID is set (lib/feedback/feedback.ts).
import { handleUpdate, safeEqual, telegramEnv, telegramSender, upstashStore } from "@/lib/alerts/telegram";
import { statusText } from "@/lib/alerts/readWallet";
import { botFeedback, feedbackEnv, feedbackSender } from "@/lib/feedback/feedback";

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
    const store = upstashStore(env.redisUrl, env.redisToken);
    const send = telegramSender(env.botToken);
    // Plain text to the bot is feedback (lib/feedback/feedback.ts botFeedback), forwarded when FEEDBACK_CHAT_ID is set.
    const fb = feedbackEnv(process.env).telegram;
    if (fb && (await botFeedback(update, { forward: feedbackSender(fb.botToken, fb.chatId), reply: send, store, ownerChatId: fb.chatId }))) return Response.json({ ok: true });
    await handleUpdate(update, { store, send, status: (w, t) => statusText(w, undefined, t) });
  } catch {
    // Reply 200 so Telegram does not retry forever; the user can resend the command.
  }
  return Response.json({ ok: true });
}

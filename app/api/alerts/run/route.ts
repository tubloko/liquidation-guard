// GET /api/alerts/run — scheduled Telegram alert check (S1, optional), called by .github/workflows/alerts.yml with
// "Authorization: Bearer $CRON_SECRET". Disabled (404) unless all alert env vars are set.
import { runAlerts, safeEqual, telegramEnv, telegramSender, upstashStore } from "@/lib/alerts/telegram";
import { LENDING_CALL_TIMEOUT_MS, readDeps, readWatched } from "@/lib/alerts/readWallet";
import { lendingBatch } from "@/lib/alerts/lendingBatch";
import { rpcLendingIo } from "@/lib/lending/io";
import { gmtradeBatch } from "@/lib/alerts/gmtradeBatch";
import { rpcGmtradeIo } from "@/lib/gmtrade/io";
import { rpcBusyCheck } from "@/lib/alerts/congestion";
import { hyperliquidBatch } from "@/lib/alerts/hyperliquidBatch";
import { httpHlIo } from "@/lib/hyperliquid/api";
import { feedbackEnv, feedbackSender } from "@/lib/feedback/feedback";
import { pingEnv, runPulsePing } from "@/lib/pulse/ping";
import { loadPulse } from "@/lib/pulse/load";
import { SITE_URL } from "@/lib/site.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: Request): Promise<Response> {
  const env = telegramEnv(process.env);
  if (!env) return Response.json({ error: "telegram alerts are not configured" }, { status: 404 });
  const auth = req.headers.get("authorization") ?? "";
  if (!safeEqual(auth.replace(/^Bearer /, ""), env.cronSecret)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const store = upstashStore(env.redisUrl, env.redisToken);
  // Borrow positions of all the run's wallets in one batched read; discovery kept in the store (lib/alerts/lendingBatch.ts).
  const io = rpcLendingIo({ timeoutMs: LENDING_CALL_TIMEOUT_MS });
  const lending = lendingBatch(store, io);
  // GMTrade the same way: listings cached in the store, one batched read for all the run's wallets.
  const gio = rpcGmtradeIo({ timeoutMs: LENDING_CALL_TIMEOUT_MS });
  const gmt = gmtradeBatch(store, gio);
  // Hyperliquid (EVM accounts): HIP-3 listings kept in the store, one limiter for the run (lib/alerts/hyperliquidBatch.ts).
  const hio = httpHlIo({ timeoutMs: LENDING_CALL_TIMEOUT_MS, budget: 1000 });
  const hl = hyperliquidBatch(store, hio);
  const deps = readDeps(lending.lending, gmt.gmtrade, hl.hyperliquid);
  // Network-fee hint (lib/alerts/congestion.ts): at most one call per protocol, only in runs that send a Kamino / marginfi alert.
  const busy = rpcBusyCheck();
  // Owner ping (lib/pulse/ping.ts): one message to FEEDBACK_CHAT_ID when the market pulse turns Hot. Off unless
  // PULSE_PING=on; never sent to subscribers; runs beside the alerts and never fails them.
  const owner = feedbackEnv(process.env).telegram;
  const ping = runPulsePing({
    env: pingEnv(process.env),
    store,
    send: owner ? feedbackSender(owner.botToken, owner.chatId) : null,
    pulse: () => loadPulse(),
    site: process.env.NEXT_PUBLIC_SITE_URL || SITE_URL,
  });
  const r = await runAlerts({
    store,
    send: telegramSender(env.botToken),
    read: (w) => readWatched(w, deps),
    prefetch: async (wallets, deadline) => {
      // Solana wallets go to the Solana readers, EVM accounts to Hyperliquid only.
      const sol = wallets.filter((w) => !w.startsWith("0x"));
      await Promise.all([lending.prefetch(sol, deadline), gmt.prefetch(sol, deadline), hl.prefetch(wallets, deadline)]);
    },
    site: process.env.NEXT_PUBLIC_SITE_URL,
    busy: busy.check,
    budgetMs: 40_000, // maxDuration is 60 s: what is left after 40 s is the next run's
    concurrency: 4,
  });
  return Response.json({ ...r, pulse: await ping, lending: { ...lending.stats, calls: io.count }, gmtrade: { ...gmt.stats, calls: gio.count }, hyperliquid: { ...hl.stats, calls: hio.count }, fees: busy.calls });
}

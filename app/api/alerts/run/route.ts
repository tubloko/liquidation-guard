// GET /api/alerts/run — scheduled Telegram alert check (S1, optional), called by .github/workflows/alerts.yml with
// "Authorization: Bearer $CRON_SECRET". Disabled (404) unless all alert env vars are set.
import { runAlerts, safeEqual, telegramEnv, telegramSender, upstashStore } from "@/lib/alerts/telegram";
import { LENDING_CALL_TIMEOUT_MS, readDeps, readWatched } from "@/lib/alerts/readWallet";
import { lendingBatch } from "@/lib/alerts/lendingBatch";
import { rpcLendingIo } from "@/lib/lending/io";
import { gmtradeBatch } from "@/lib/alerts/gmtradeBatch";
import { rpcGmtradeIo } from "@/lib/gmtrade/io";
import { rpcBusyCheck } from "@/lib/alerts/congestion";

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
  const deps = readDeps(lending.lending, gmt.gmtrade);
  // Network-fee hint (lib/alerts/congestion.ts): at most one call per protocol, only in runs that send a Kamino / marginfi alert.
  const busy = rpcBusyCheck();
  const r = await runAlerts({
    store,
    send: telegramSender(env.botToken),
    read: (w) => readWatched(w, deps),
    prefetch: async (wallets, deadline) => void (await Promise.all([lending.prefetch(wallets, deadline), gmt.prefetch(wallets, deadline)])),
    site: process.env.NEXT_PUBLIC_SITE_URL,
    busy: busy.check,
    budgetMs: 40_000, // maxDuration is 60 s: what is left after 40 s is the next run's
    concurrency: 4,
  });
  return Response.json({ ...r, lending: { ...lending.stats, calls: io.count }, gmtrade: { ...gmt.stats, calls: gio.count }, fees: busy.calls });
}

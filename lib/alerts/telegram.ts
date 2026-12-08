// S1 Telegram alerts: deep-link payload, webhook command handling and the scheduled evaluation. All I/O is injected
// (store, Telegram sender, position reader) so it is unit-tested with fakes. Enabled only when the server env has
// TELEGRAM_BOT_TOKEN + UPSTASH_REDIS_REST_URL/TOKEN (+ TELEGRAM_WEBHOOK_SECRET, CRON_SECRET); see README "Telegram alerts".
import { asReadResult, detectCrossings, distanceText, type AlertEvent, type ReadResult, type Watched } from "./crossing";
import { alertLink } from "./deeplink";

export const MAX_WALLETS_PER_CHAT = 3;
export const MAX_SUBSCRIPTIONS = 300;
export const DEDUPE_SECONDS = 3600;

const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** `<wallet>_<threshold in bps>`: ≤ 64 chars, Telegram's allowed start-parameter charset [A-Za-z0-9_-]. */
export function startPayload(wallet: string, pct: number): string {
  return `${wallet}_${Math.round(Math.min(50, Math.max(0.5, pct)) * 100)}`;
}
export function parseStartPayload(s: string): { wallet: string; threshold: number } | null {
  const m = /^([1-9A-HJ-NP-Za-km-z]{32,44})_(\d{1,4})$/.exec(s.trim());
  if (!m) return null;
  const bps = Number(m[2]);
  if (bps < 50 || bps > 5000) return null;
  return { wallet: m[1], threshold: bps / 10_000 };
}

/** Minimal key-value store (Upstash Redis REST in production, a Map in tests). */
export interface Store {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, opts?: { exSeconds?: number; nx?: boolean }): Promise<boolean>;
  del(key: string): Promise<void>;
  sadd(key: string, member: string): Promise<void>;
  srem(key: string, member: string): Promise<void>;
  smembers(key: string): Promise<string[]>;
}

export interface Sub { chatId: string; wallet: string; threshold: number; createdAt: number }
const SUBS = "subs"; // set of "<chatId>:<wallet>"
const subKey = (chatId: string, wallet: string) => `sub:${chatId}:${wallet}`;

export type Send = (chatId: string, text: string) => Promise<void>;

export async function listSubs(store: Store): Promise<Sub[]> {
  const out: Sub[] = [];
  for (const m of await store.smembers(SUBS)) {
    const [chatId, wallet] = m.split(":");
    const raw = await store.get(subKey(chatId, wallet));
    if (raw) out.push(JSON.parse(raw));
  }
  return out;
}

/** Handles one Telegram update (/start <payload>, /stop, /status). Returns the reply text, or null to ignore. */
export async function handleUpdate(
  update: any,
  deps: { store: Store; send: Send; status?: (wallet: string) => Promise<string>; now?: number },
): Promise<string | null> {
  const msg = update?.message;
  const chatId = msg?.chat?.id;
  const text: string = typeof msg?.text === "string" ? msg.text.trim() : "";
  if (chatId === undefined || !text.startsWith("/")) return null;
  const chat = String(chatId);
  const [cmd, arg = ""] = text.split(/\s+/, 2);
  let reply: string;
  const subs = (await listSubs(deps.store)).filter((s) => s.chatId === chat);
  if (cmd === "/start") {
    const p = parseStartPayload(arg);
    if (!p) reply = "Open this bot from the Liquidation Guard site (Subscribe in Telegram) to choose a wallet and threshold.";
    else if (!subs.some((s) => s.wallet === p.wallet) && subs.length >= MAX_WALLETS_PER_CHAT) reply = `This chat already follows ${MAX_WALLETS_PER_CHAT} wallets. Send /stop first.`;
    else if (!subs.some((s) => s.wallet === p.wallet) && (await deps.store.smembers(SUBS)).length >= MAX_SUBSCRIPTIONS) reply = "The alert service is full right now. Try again later.";
    else {
      const sub: Sub = { chatId: chat, wallet: p.wallet, threshold: p.threshold, createdAt: deps.now ?? Date.now() };
      await deps.store.set(subKey(chat, p.wallet), JSON.stringify(sub));
      await deps.store.sadd(SUBS, `${chat}:${p.wallet}`);
      reply = `Subscribed: ${short(p.wallet)} — I will message when a Jupiter Perps or Phoenix position, or a Kamino / marginfi / Jupiter Lend borrow position (by the SOL move to its liquidation threshold), is closer than ${(p.threshold * 100).toFixed(1)}% to liquidation. Borrow positions that no SOL price move liquidates (SOL on both sides, no SOL leg, a JLP leg) alert on their health buffer with the same %: how much their weighted collateral can lose before the protocol's threshold. Checked every 5–15 min: an early warning, not a guarantee. /stop to unsubscribe, /status for current distances.`;
    }
  } else if (cmd === "/stop") {
    for (const s of subs) {
      await deps.store.del(subKey(chat, s.wallet));
      await deps.store.srem(SUBS, `${chat}:${s.wallet}`);
      await deps.store.del(`armed:${chat}:${s.wallet}`);
    }
    reply = subs.length ? `Unsubscribed from ${subs.length} wallet(s).` : "No subscriptions in this chat.";
  } else if (cmd === "/status") {
    if (!subs.length) reply = "No subscriptions in this chat.";
    else if (!deps.status) reply = "Status is unavailable.";
    else reply = (await Promise.all(subs.map((s) => deps.status!(s.wallet)))).join("\n\n");
  } else return null;
  await deps.send(chat, reply);
  return reply;
}

const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

/**
 * Text of a "below" alert. The last line links back to this wallet's cockpit with the position highlighted; for a
 * Jupiter position the page also offers the add-collateral preview there (behind a button: nothing is built or
 * signed from the link). Sent with disable_web_page_preview, so the link shows no card.
 */
export function belowMessage(e: Pick<AlertEvent, "id" | "label" | "distance" | "metric">, s: Pick<Sub, "wallet" | "threshold">, site?: string): string {
  const head = `⚠️ ${e.label} (${short(s.wallet)}): ${distanceText(e)} — below your ${(s.threshold * 100).toFixed(1)}% alert.`;
  const link = alertLink(site, s.wallet, e.id);
  if (!link) return head;
  return `${head}\n${e.id.startsWith("jup:") ? "Open the position (you can preview adding collateral there)" : "Open the position"}: ${link}`;
}

/**
 * Scheduled evaluation: for each subscription read the wallet's positions, detect crossings against the stored
 * per-subscription state, send at most one "below" message per position per hour and one "recovered" message.
 * Bounded: wallets are read `concurrency` at a time, nothing new starts after `budgetMs` (kept below the route's
 * maxDuration), and the start rotates (`alerts:cursor` in the store) so the wallets left for the next run are not
 * always the same ones. `prefetch` (optional) reads what can be batched for the run's wallets first (borrow positions,
 * lib/alerts/lendingBatch.ts), within the same budget.
 */
export async function runAlerts(deps: {
  store: Store;
  send: Send;
  read: (wallet: string) => Promise<Watched[] | ReadResult>;
  /** Site origin for the link in a "below" message (lib/alerts/deeplink.ts); the public site when absent. */
  site?: string;
  prefetch?: (wallets: string[], deadline: number) => Promise<void>;
  budgetMs?: number;
  concurrency?: number;
  /** Time limit of one wallet's read; past it the wallet counts as an error for this run. */
  readTimeoutMs?: number;
  now?: () => number;
}): Promise<{ subs: number; sent: number; errors: number; checked: number; skipped: number }> {
  const now = deps.now ?? Date.now;
  const t0 = now();
  const deadline = t0 + (deps.budgetMs ?? 40_000);
  const subs = await listSubs(deps.store);
  // Wallets in a rotating order: this run starts where the last one stopped.
  const all = [...new Set(subs.map((s) => s.wallet))].sort();
  const cursor = Number((await deps.store.get(CURSOR)) ?? 0) || 0;
  const start = all.length ? cursor % all.length : 0;
  const order = [...all.slice(start), ...all.slice(0, start)];
  if (deps.prefetch && order.length) await deps.prefetch(order, deadline).catch(() => {});
  let sent = 0, errors = 0, checked = 0, done = 0, next = 0;
  const bySub = new Map<string, Sub[]>();
  for (const s of subs) bySub.set(s.wallet, [...(bySub.get(s.wallet) ?? []), s]);
  const timeout = deps.readTimeoutMs ?? 15_000;
  const readOne = (w: string): Promise<ReadResult> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([
      deps.read(w).then(asReadResult),
      new Promise<never>((_, rej) => (timer = setTimeout(() => rej(new Error("read timed out")), timeout))),
    ]).finally(() => clearTimeout(timer));
  };
  const handle = async (wallet: string) => {
    let res: ReadResult;
    try {
      res = await readOne(wallet);
    } catch {
      errors += bySub.get(wallet)!.length;
      return;
    }
    for (const s of bySub.get(wallet)!) {
      checked++;
      try {
        const { items, errors: readErrors } = res;
        // A venue that could not be read is an error for this run (positions there are unknown, not absent); the
        // positions that were read are still checked. Unknown distances keep their alert state (detectCrossings).
        if (readErrors.length) errors++;
        const armedKey = `armed:${s.chatId}:${s.wallet}`;
        const armed = new Set<string>(JSON.parse((await deps.store.get(armedKey)) ?? "[]"));
        const { events, next: nextArmed } = detectCrossings(items, s.threshold, armed);
        await deps.store.set(armedKey, JSON.stringify([...nextArmed]));
        for (const e of events) {
          if (e.kind === "below") {
            const fresh = await deps.store.set(`dedupe:${s.chatId}:${e.id}`, "1", { exSeconds: DEDUPE_SECONDS, nx: true });
            if (!fresh) continue;
            await deps.send(s.chatId, belowMessage(e, s, deps.site));
          } else {
            await deps.send(s.chatId, `✅ ${e.label} (${short(s.wallet)}) is back above ${(s.threshold * 100).toFixed(1)}%: ${distanceText({ distance: e.distance ?? 0, metric: e.metric })}.`);
          }
          sent++;
        }
      } catch {
        errors++;
      }
    }
  };
  const worker = async () => {
    while (next < order.length && now() < deadline) {
      const w = order[next++];
      await handle(w);
      done++;
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, deps.concurrency ?? 4) }, worker));
  if (all.length) await deps.store.set(CURSOR, String((start + done) % all.length)).catch(() => false);
  const skipped = order.slice(next).reduce((n, w) => n + bySub.get(w)!.length, 0);
  return { subs: subs.length, sent, errors, checked, skipped };
}
const CURSOR = "alerts:cursor";

// ---- production adapters (fetch-based; no SDKs) ------------------------------------------------------------------
export function upstashStore(url: string, token: string, fetchImpl: typeof fetch = fetch): Store {
  const call = async (cmd: (string | number)[]) => {
    const r = await fetchImpl(url, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(cmd) });
    if (!r.ok) throw new Error(`store HTTP ${r.status}`);
    return ((await r.json()) as { result: unknown }).result;
  };
  return {
    get: async (k) => (await call(["GET", k])) as string | null,
    set: async (k, v, o = {}) => {
      const cmd: (string | number)[] = ["SET", k, v];
      if (o.exSeconds) cmd.push("EX", o.exSeconds);
      if (o.nx) cmd.push("NX");
      return (await call(cmd)) === "OK";
    },
    del: async (k) => void (await call(["DEL", k])),
    sadd: async (k, m) => void (await call(["SADD", k, m])),
    srem: async (k, m) => void (await call(["SREM", k, m])),
    smembers: async (k) => ((await call(["SMEMBERS", k])) as string[]) ?? [],
  };
}

export function telegramSender(token: string, fetchImpl: typeof fetch = fetch): Send {
  return async (chatId, text) => {
    const r = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
    });
    if (!r.ok) throw new Error(`telegram HTTP ${r.status}`);
  };
}

/** Constant-time string comparison for secrets. */
export function safeEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}

export interface TelegramEnv { botToken: string; webhookSecret: string; cronSecret: string; redisUrl: string; redisToken: string }
/** All five server env vars, or null (feature disabled). */
export function telegramEnv(env: Record<string, string | undefined>): TelegramEnv | null {
  const v = {
    botToken: env.TELEGRAM_BOT_TOKEN, webhookSecret: env.TELEGRAM_WEBHOOK_SECRET, cronSecret: env.CRON_SECRET,
    redisUrl: env.UPSTASH_REDIS_REST_URL, redisToken: env.UPSTASH_REDIS_REST_TOKEN,
  };
  return Object.values(v).every((x) => typeof x === "string" && x.length > 0) ? (v as TelegramEnv) : null;
}

export { B58 as BASE58_RE };

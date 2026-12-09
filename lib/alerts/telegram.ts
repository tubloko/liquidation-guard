// S1 Telegram alerts: deep-link payload, webhook command handling and the scheduled evaluation. All I/O is injected
// (store, Telegram sender, position reader, network-fee check) so it is unit-tested with fakes. Enabled only when the
// server env has TELEGRAM_BOT_TOKEN + UPSTASH_REDIS_REST_URL/TOKEN (+ TELEGRAM_WEBHOOK_SECRET, CRON_SECRET); see README
// "Telegram alerts". Tiers, cool-downs and the per-protocol default lines: lib/alerts/tiers.ts; docs/alerts.md.
import { asReadResult, distanceText, type AlertEvent, type ReadResult, type Tier, type Watched } from "./crossing";
import { alertLink } from "./deeplink";
import { ALERT_PROTOCOLS, DEFAULT_LINE, linesFor, parseTierState, protocolOf, PROTOCOL_LABEL, sameState, stepTiers, TIER_RANK, type AlertProtocol, type TierState } from "./tiers";
import { SITE_URL } from "@/lib/site.mjs";

export const MAX_WALLETS_PER_CHAT = 3;
export const MAX_SUBSCRIPTIONS = 300;
/** Messages per chat per rolling hour: Watch, Danger, "worse" and recovery messages stop at the soft cap; a message
 *  with Imminent or Liquidated may go on up to the hard cap. A message over the cap is not sent and its alerts are
 *  re-evaluated at the next check (deferred, not lost). */
export const CHAT_CAP_SOFT = 6;
export const CHAT_CAP_HARD = 12;
const HOUR_MS = 3_600_000;

const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export { startPayload, parseStartPayload } from "./payload";
import { parseStartPayload } from "./payload";

/** "/threshold 8", "/threshold 7.5%", "/threshold auto": the watch line as a fraction, null for the defaults, or
 *  undefined when the argument is not one of those (0.5–50 %). */
export function parseThresholdArg(arg: string): number | null | undefined {
  const t = arg.trim().toLowerCase();
  if (t === "auto" || t === "default") return null;
  const m = /^(\d{1,2}(?:[.,]\d)?)\s*%?$/.exec(t);
  if (!m) return undefined;
  const pct = Number(m[1].replace(",", "."));
  return pct >= 0.5 && pct <= 50 ? Math.round(pct * 10) / 1000 : undefined;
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

/** `threshold`: the watch line as a fraction, or null = each protocol's default line. */
export interface Sub { chatId: string; wallet: string; threshold: number | null; createdAt: number }
const SUBS = "subs"; // set of "<chatId>:<wallet>"
const subKey = (chatId: string, wallet: string) => `sub:${chatId}:${wallet}`;
/** Per subscription: lib/alerts/tiers.ts TierState as JSON (v1 stored an array of ids; parseTierState reads both). */
const armedKey = (chatId: string, wallet: string) => `armed:${chatId}:${wallet}`;
const capKey = (chatId: string) => `cap:${chatId}`;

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

const pct1 = (f: number) => `${Math.round(f * 1000) / 10}%`;
/** "Kamino 12% · marginfi 12% · …" or "8%" (the user's own): the watch lines in effect. */
export function linesText(threshold: number | null): string {
  if (threshold !== null) {
    const l = linesFor(threshold);
    return `Watch ${pct1(l.watch)} · Danger ${pct1(l.danger)} · Imminent ${pct1(l.imminent)}`;
  }
  const by = new Map<number, string[]>();
  for (const p of ALERT_PROTOCOLS) by.set(DEFAULT_LINE[p], [...(by.get(DEFAULT_LINE[p]) ?? []), PROTOCOL_LABEL[p]]);
  return `Watch ${[...by].map(([v, ps]) => `${pct1(v)} (${ps.join(", ")})`).join(", ")}; Danger at half, Imminent at a quarter`;
}

/** Handles one Telegram update (/start <payload>, /threshold, /stop, /status). Returns the reply text, or null to ignore. */
export async function handleUpdate(
  update: any,
  deps: { store: Store; send: Send; status?: (wallet: string, threshold: number | null) => Promise<string>; now?: number },
): Promise<string | null> {
  const msg = update?.message;
  const chatId = msg?.chat?.id;
  const text: string = typeof msg?.text === "string" ? msg.text.trim() : "";
  if (chatId === undefined || !text.startsWith("/")) return null;
  const chat = String(chatId);
  const [cmdRaw, arg = ""] = text.split(/\s+/, 2);
  const cmd = cmdRaw.replace(/@\w+$/, ""); // "/status@bot" in groups
  let reply: string;
  const subs = (await listSubs(deps.store)).filter((s) => s.chatId === chat);
  if (cmd === "/start") {
    const p = parseStartPayload(arg);
    if (!p) reply = `Start from the site: Alerts → Subscribe in Telegram.\n${SITE_URL}`;
    else if (!subs.some((s) => s.wallet === p.wallet) && subs.length >= MAX_WALLETS_PER_CHAT) reply = `This chat already follows ${MAX_WALLETS_PER_CHAT} wallets. Send /stop first.`;
    else if (!subs.some((s) => s.wallet === p.wallet) && (await deps.store.smembers(SUBS)).length >= MAX_SUBSCRIPTIONS) reply = "The alert service is full right now. Try again later.";
    else {
      const sub: Sub = { chatId: chat, wallet: p.wallet, threshold: p.threshold, createdAt: deps.now ?? Date.now() };
      await deps.store.set(subKey(chat, p.wallet), JSON.stringify(sub));
      await deps.store.sadd(SUBS, `${chat}:${p.wallet}`);
      reply = [
        `Subscribed: ${short(p.wallet)}.`,
        `Lines: ${linesText(p.threshold)}.`,
        "Perps: distance to the liquidation price. Borrows: the SOL move to liquidation, or the health buffer when SOL does not trigger it.",
        "Checked every 5–15 min. An early warning, not a guarantee.",
        "/status · /threshold <percent|auto> · /stop",
      ].join("\n");
    }
  } else if (cmd === "/stop") {
    for (const s of subs) {
      await deps.store.del(subKey(chat, s.wallet));
      await deps.store.srem(SUBS, `${chat}:${s.wallet}`);
      await deps.store.del(armedKey(chat, s.wallet));
    }
    await deps.store.del(capKey(chat));
    reply = subs.length ? `Unsubscribed from ${subs.length} wallet(s).` : "No subscriptions in this chat.";
  } else if (cmd === "/threshold") {
    const t = parseThresholdArg(arg);
    if (!subs.length) reply = "No subscriptions in this chat.";
    else if (t === undefined) reply = "Send /threshold 8 (a watch line from 0.5 to 50%) or /threshold auto (each protocol's default).";
    else {
      // A new line re-evaluates from scratch (as in the tab): positions below it alert once at the next check.
      for (const s of subs) {
        await deps.store.set(subKey(chat, s.wallet), JSON.stringify({ ...s, threshold: t }));
        await deps.store.del(armedKey(chat, s.wallet));
      }
      reply = `Lines for ${subs.length} wallet(s): ${linesText(t)}.`;
    }
  } else if (cmd === "/status") {
    if (!subs.length) reply = "No subscriptions in this chat.";
    else if (!deps.status) reply = "Status is unavailable.";
    else reply = (await Promise.all(subs.map(async (s) => `${await deps.status!(s.wallet, s.threshold)}\nLines: ${linesText(s.threshold)}.`))).join("\n\n");
  } else return null;
  await deps.send(chat, reply);
  return reply;
}

const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
/** Labels come from token symbols: no control characters, no line breaks, bounded. Messages are sent as plain text
 *  (no parse_mode), so nothing else needs escaping. */
export const cleanLabel = (s: string) => s.replace(/[\u0000-\u001F\u007F​-‏‪-‮⁦-⁩]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 64);

const HEAD: Record<Exclude<Tier, "safe">, string> = {
  watch: "🟡 Watch",
  danger: "🟠 Danger",
  imminent: "🔴 Liquidation imminent",
  liquidated: "⛔ Liquidated",
};
const money = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: n >= 1000 ? 0 : n >= 1 ? 2 : 4 })}`;
/** "SOL $61.20 · liq. $58.40" (either part left out when unknown), or "" without a price. */
export function priceText(e: Pick<AlertEvent, "price">): string {
  const p = e.price;
  if (!p) return "";
  const parts = [p.mark !== null && Number.isFinite(p.mark) ? `${p.asset} ${money(p.mark)}` : null, p.liq !== null && Number.isFinite(p.liq) ? `liq. ${money(p.liq)}` : null].filter(Boolean);
  return parts.join(" · ");
}

/** Hint line when the network fee market is busy around this position's protocol (Kamino, marginfi only). */
export const BUSY_LINE = "Network busy: a repay or deposit may land late.";

/**
 * One alert as a few short lines: tier · position · wallet, then distance · price, an optional network hint, and the
 * link back to the cockpit with the position highlighted (lib/alerts/deeplink.ts; nothing is built or signed from the
 * link). Sent with disable_web_page_preview, so the link shows no card.
 */
export function belowMessage(e: Pick<AlertEvent, "id" | "label" | "distance" | "metric" | "tier" | "worse" | "price">, s: Pick<Sub, "wallet">, site?: string, busy = false): string {
  const tier = e.tier === "safe" ? "watch" : e.tier;
  const head = `${HEAD[tier]}${e.worse ? " (closer)" : ""}: ${cleanLabel(e.label)} (${short(s.wallet)})`;
  const price = priceText(e);
  const body = `${distanceText(e)}${price ? ` · ${price}` : ""}`;
  const link = alertLink(site || SITE_URL, s.wallet, e.id);
  return [head, body, busy ? BUSY_LINE : null, link].filter(Boolean).join("\n");
}
export function recoveredMessage(e: Pick<AlertEvent, "label" | "distance" | "metric" | "line">, s: Pick<Sub, "wallet">): string {
  return `✅ Back above ${pct1(e.line)}: ${cleanLabel(e.label)} (${short(s.wallet)}) · ${distanceText({ distance: e.distance ?? 0, metric: e.metric })}`;
}
/** A message for one subscription's events of one check: the most severe first, blank line between alerts. */
export function composeMessage(events: AlertEvent[], s: Pick<Sub, "wallet">, site?: string, busy: ReadonlySet<AlertProtocol> = new Set()): string {
  const order = [...events].sort((a, b) => sev(b) - sev(a));
  return order.map((e) => (e.kind === "recovered" ? recoveredMessage(e, s) : belowMessage(e, s, site, busy.has(protocolOf(e.id))))).join("\n\n");
}
const sev = (e: AlertEvent) => (e.kind === "recovered" ? -1 : TIER_RANK[e.tier] + (e.worse ? 0.5 : 0));
const urgent = (events: AlertEvent[]) => events.some((e) => e.kind === "below" && TIER_RANK[e.tier] >= TIER_RANK.imminent);

/** Network fee check for a protocol (lib/alerts/congestion.ts): true = busy, false = calm, null = no answer. */
export type BusyCheck = (p: AlertProtocol) => Promise<boolean | null>;
const BUSY_PROTOCOLS: ReadonlySet<AlertProtocol> = new Set(["kamino", "marginfi"]);

/**
 * Scheduled evaluation: for each subscription read the wallet's positions, step the tiers against the stored
 * per-subscription state (lib/alerts/tiers.ts) and send at most one message per subscription per check, within the
 * chat's hourly cap. Bounded: wallets are read `concurrency` at a time, nothing new starts after `budgetMs` (kept
 * below the route's maxDuration), and the start rotates (`alerts:cursor` in the store) so the wallets left for the
 * next run are not always the same ones. `prefetch` (optional) reads what can be batched for the run's wallets first
 * (borrow positions, lib/alerts/lendingBatch.ts), within the same budget. `busy` (optional) is asked at most once per
 * protocol per run, and only when a message about a Kamino or marginfi position is about to go out.
 */
export async function runAlerts(deps: {
  store: Store;
  send: Send;
  read: (wallet: string) => Promise<Watched[] | ReadResult>;
  /** Site origin for the link in a "below" message (lib/alerts/deeplink.ts); the public site when absent. */
  site?: string;
  prefetch?: (wallets: string[], deadline: number) => Promise<void>;
  busy?: BusyCheck;
  budgetMs?: number;
  concurrency?: number;
  /** Time limit of one wallet's read; past it the wallet counts as an error for this run. */
  readTimeoutMs?: number;
  now?: () => number;
}): Promise<{ subs: number; sent: number; errors: number; checked: number; skipped: number; capped: number; events: number }> {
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
  let sent = 0, errors = 0, checked = 0, done = 0, next = 0, capped = 0, eventCount = 0;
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
  // Hourly cap per chat: send times kept in the store (`cap:<chat>`), read once per chat per run.
  const caps = new Map<string, Promise<number[]>>();
  const capOf = (chat: string) => {
    if (!caps.has(chat))
      caps.set(
        chat,
        deps.store.get(capKey(chat)).then((r) => {
          try {
            const a = JSON.parse(r ?? "[]");
            return Array.isArray(a) ? a.filter((x): x is number => typeof x === "number" && now() - x < HOUR_MS) : [];
          } catch {
            return [];
          }
        }),
      );
    return caps.get(chat)!;
  };
  const busyMemo = new Map<AlertProtocol, Promise<boolean | null>>();
  const busyFor = async (events: AlertEvent[]): Promise<Set<AlertProtocol>> => {
    const out = new Set<AlertProtocol>();
    if (!deps.busy) return out;
    for (const p of new Set(events.filter((e) => e.kind === "below").map((e) => protocolOf(e.id)))) {
      if (!BUSY_PROTOCOLS.has(p)) continue;
      if (!busyMemo.has(p)) busyMemo.set(p, deps.busy(p).catch(() => null));
      if (await busyMemo.get(p)) out.add(p);
    }
    return out;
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
        // positions that were read are still checked. Unknown distances keep their alert state (lib/alerts/tiers.ts).
        if (readErrors.length) errors++;
        const key = armedKey(s.chatId, s.wallet);
        const prev = parseTierState(await deps.store.get(key));
        const step = stepTiers(items, s.threshold, prev, now());
        let state: TierState = step.next;
        if (step.events.length) {
          eventCount += step.events.length;
          const times = await capOf(s.chatId);
          const limit = urgent(step.events) ? CHAT_CAP_HARD : CHAT_CAP_SOFT;
          if (times.length >= limit) {
            // Over the cap: nothing is sent; these alerts are re-evaluated at the next check.
            capped++;
            state = { ...step.next, ...step.undo };
          } else {
            await deps.send(s.chatId, composeMessage(step.events, s, deps.site, await busyFor(step.events)));
            times.push(now());
            await deps.store.set(capKey(s.chatId), JSON.stringify(times), { exSeconds: 3600 });
            sent++;
          }
        }
        if (!sameState(prev, state)) await deps.store.set(key, JSON.stringify(state));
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
  return { subs: subs.length, sent, errors, checked, skipped, capped, events: eventCount };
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

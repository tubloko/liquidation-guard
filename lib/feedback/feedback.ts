// Feedback (POST /api/feedback): validation, honeypot, rate limits, the Telegram message to the owner and the Redis
// copy. All I/O is injected (Telegram sender, store, IP hash, clock) so it is unit-tested with fakes; the route wires
// the real adapters.
//
// Sinks (either is enough; with neither the API answers 503 "unconfigured" and the dialog shows the fallback link):
//   Telegram  TELEGRAM_BOT_TOKEN + FEEDBACK_CHAT_ID: one sendMessage to the owner's chat, parse_mode HTML with every
//             user-supplied value escaped (& < >), link previews off.
//   Redis     the waitlist's database (WAITLIST_REDIS_REST_* or the UPSTASH_REDIS_REST_* fallback, lib/waitlist):
//             LPUSH of one JSON record to "feedback:v1", LTRIM to the newest STORE_CAP records and EXPIRE of the list
//             STORE_TTL_S (180 days) after the newest record, in one MULTI/EXEC. So at most 500 messages are kept,
//             and all of them are deleted 180 days after the last one arrived.
// Limits: RATE_LIMIT submissions per salted IP hash (IPv6: per /64) per hour and GLOBAL_LIMIT per hour in all, counted
// in Redis when configured; the route adds a per-instance in-memory bucket in front (the only limit without Redis).
// Never logged: message bodies, contacts, IPs, tokens.
import { createHash } from "node:crypto";
import { parseContact } from "@/lib/waitlist/contact";
import { THEMES, type Theme } from "@/lib/ui/theme";
import { waitlistEnv } from "@/lib/waitlist/waitlist";
import {
  BROWSERS, FEEDBACK_HONEYPOT, MAX_CONTACT, MAX_MESSAGE, MAX_PAGE, MIN_MESSAGE, redactPath, TAG_IDS, TAGS, VIEWPORTS,
  type Browser, type FeedbackCode, type TagId, type Viewport,
} from "./shared";

export const RATE_LIMIT = 5;
export const RATE_WINDOW_S = 3600;
export const GLOBAL_LIMIT = 100;
export const STORE_KEY = "feedback:v1";
export const STORE_CAP = 500;
export const STORE_TTL_S = 180 * 86_400;
export const GLOBAL_RATE_KEY = "fb:rl:all";
export const rateKey = (ipHash: string) => `fb:rl:${ipHash}`;

export const CONTACT_INVALID = "Enter a Telegram @username or an e-mail, or leave it empty.";
export const MESSAGE_INVALID = `Write ${MIN_MESSAGE}–${MAX_MESSAGE} characters.`;

export interface FeedbackRecord {
  at: string;
  message: string;
  tags: TagId[];
  contact: string | null;
  page: string;
  theme: Theme | null;
  viewport: Viewport | null;
  browser: Browser | null;
  commit: string | null;
}

export interface FeedbackStore {
  /** Fixed-window counter (created with its expiry in the same atomic step); returns the new value. */
  incrWindow(key: string, ttlSeconds: number): Promise<number>;
  /** LPUSH + LTRIM 0 cap-1 + EXPIRE ttl, atomically. */
  pushCapped(key: string, value: string, cap: number, ttlSeconds: number): Promise<void>;
}
export type FeedbackSend = (html: string) => Promise<void>;

export interface Result { status: number; body: { ok: true } | { ok: false; code: FeedbackCode; error: string } }
const ok = (): Result => ({ status: 200, body: { ok: true } });
const fail = (status: number, code: FeedbackCode, error: string): Result => ({ status, body: { ok: false, code, error } });

// Control characters (except tab and newline) and bidi overrides are removed from free text.
const clean = (s: string) => s.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000B-\u001F\u007F‪-‮⁦-⁩]/g, "");
const PAGE_RE = /^\/[A-Za-z0-9/_.~%[\]-]*$/;

/** The validated record, or an error message. `page` is redacted unless attachWallet is true. */
export function parseFeedback(body: unknown, now: number, commit: string | null): FeedbackRecord | string {
  if (!body || typeof body !== "object" || Array.isArray(body)) return "Invalid request.";
  const b = body as Record<string, unknown>;
  if (typeof b.message !== "string") return MESSAGE_INVALID;
  const message = clean(b.message).trim();
  if (message.length < MIN_MESSAGE || message.length > MAX_MESSAGE) return MESSAGE_INVALID;
  let tags: TagId[] = [];
  if (b.tags !== undefined) {
    if (!Array.isArray(b.tags) || b.tags.length > TAGS.length || !b.tags.every((t) => typeof t === "string" && TAG_IDS.includes(t))) return "Invalid request.";
    tags = TAGS.map((t) => t.id).filter((id) => (b.tags as string[]).includes(id));
  }
  let contact: string | null = null;
  if (b.contact !== undefined && b.contact !== null && !(typeof b.contact === "string" && b.contact.trim() === "")) {
    if (typeof b.contact !== "string" || b.contact.length > MAX_CONTACT) return CONTACT_INVALID;
    const c = parseContact(b.contact);
    if (!c) return CONTACT_INVALID;
    contact = c.value;
  }
  const rawPage = typeof b.page === "string" ? b.page.split(/[?#]/, 1)[0] : "/";
  const page0 = rawPage.length <= MAX_PAGE && PAGE_RE.test(rawPage) ? rawPage : "/";
  const page = b.attachWallet === true ? page0 : redactPath(page0);
  const pick = <T extends string>(v: unknown, list: readonly T[]): T | null => (typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : null);
  return {
    at: new Date(now).toISOString(),
    message,
    tags,
    contact,
    page,
    theme: pick(b.theme, THEMES),
    viewport: pick(b.viewport, VIEWPORTS),
    browser: pick(b.browser, BROWSERS),
    commit,
  };
}

export const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The owner's Telegram message (parse_mode HTML). Every value that came from the request is escaped. */
export function telegramText(r: FeedbackRecord): string {
  const tagLabels = r.tags.map((id) => TAGS.find((t) => t.id === id)!.label);
  const meta = [r.theme, r.viewport, r.browser, r.commit].filter(Boolean).join(" · ");
  return [
    `<b>Feedback</b>${tagLabels.length ? ` · ${escapeHtml(tagLabels.join(", "))}` : ""}`,
    "",
    escapeHtml(r.message),
    "",
    r.contact ? `Contact: ${escapeHtml(r.contact)}` : "Contact: none",
    `Page: ${escapeHtml(r.page)}`,
    meta ? escapeHtml(meta) : null,
  ]
    .filter((l) => l !== null)
    .join("\n");
}

export interface Limits { perIp: number; global: number }

/** POST body: FeedbackPayload (lib/feedback/shared.ts). At least one of `send` / `store` must be given. */
export async function handleFeedback(
  body: unknown,
  ctx: { send?: FeedbackSend; store?: FeedbackStore; ipHash: string; now: number; commit?: string | null; limits?: Partial<Limits> },
): Promise<Result> {
  if (!ctx.send && !ctx.store) return fail(503, "unconfigured", "Feedback is not set up on this deployment.");
  const lim = { perIp: RATE_LIMIT, global: GLOBAL_LIMIT, ...ctx.limits };
  // Honeypot: a hidden field people never fill. Bots get the normal answer; nothing is sent, stored or counted.
  if (body && typeof body === "object") {
    const hp = (body as Record<string, unknown>)[FEEDBACK_HONEYPOT];
    if (typeof hp === "string" && hp.trim() !== "") return ok();
  }
  const rec = parseFeedback(body, ctx.now, ctx.commit ?? null);
  if (typeof rec === "string") return fail(400, "invalid", rec);
  if (ctx.store) {
    try {
      if ((await ctx.store.incrWindow(rateKey(ctx.ipHash), RATE_WINDOW_S)) > lim.perIp) return fail(429, "rate_limited", "Too many messages from this network. Try again in an hour.");
      if ((await ctx.store.incrWindow(GLOBAL_RATE_KEY, RATE_WINDOW_S)) > lim.global) return fail(503, "busy", "Too many messages right now. Try again in an hour.");
    } catch {
      if (!ctx.send) return fail(502, "failed", "Could not send. Try again later.");
    }
  }
  const [sent, stored] = await Promise.all([
    ctx.send ? ctx.send(telegramText(rec)).then(() => true, () => false) : Promise.resolve(false),
    ctx.store ? ctx.store.pushCapped(STORE_KEY, JSON.stringify(rec), STORE_CAP, STORE_TTL_S).then(() => true, () => false) : Promise.resolve(false),
  ]);
  return sent || stored ? ok() : fail(502, "failed", "Could not send. Try again later.");
}

export interface FeedbackEnv {
  telegram: { botToken: string; chatId: string } | null;
  redis: { url: string; token: string } | null;
  salt: string;
}
/** What is configured. Telegram: TELEGRAM_BOT_TOKEN + FEEDBACK_CHAT_ID. Redis: the waitlist's database. */
export function feedbackEnv(env: Record<string, string | undefined>): FeedbackEnv {
  const botToken = env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = env.FEEDBACK_CHAT_ID?.trim();
  const telegram = botToken && chatId && /^(-?\d{1,20}|@[A-Za-z0-9_]{5,32})$/.test(chatId) ? { botToken, chatId } : null;
  const wl = waitlistEnv(env);
  const redis = wl ? { url: wl.redisUrl, token: wl.redisToken } : null;
  const salt = wl?.salt ?? createHash("sha256").update(`feedback-salt\n${botToken ?? ""}`).digest("hex");
  return { telegram, redis, salt };
}

/** Telegram sendMessage to the owner's chat (HTML, no link previews). Throws on a non-2xx answer. */
export function feedbackSender(botToken: string, chatId: string, fetchImpl: typeof fetch = fetch): FeedbackSend {
  return async (html) => {
    const r = await fetchImpl(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: html, parse_mode: "HTML", disable_web_page_preview: true }),
    });
    if (!r.ok) throw new Error(`telegram HTTP ${r.status}`);
  };
}

/** Upstash Redis REST adapter (fetch only). Both operations are one MULTI/EXEC each. */
export function upstashFeedbackStore(url: string, token: string, fetchImpl: typeof fetch = fetch): FeedbackStore {
  const multi = async (cmds: (string | number)[][]) => {
    const r = await fetchImpl(`${url.replace(/\/+$/, "")}/multi-exec`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(cmds),
    });
    if (!r.ok) throw new Error(`store HTTP ${r.status}`);
    const j = (await r.json()) as { result?: unknown; error?: string }[];
    if (!Array.isArray(j) || j.length !== cmds.length || j.some((x) => !x || x.error !== undefined)) throw new Error("store error");
    return j;
  };
  return {
    incrWindow: async (k, ttl) => Number((await multi([["SET", k, "0", "EX", ttl, "NX"], ["INCR", k]]))[1].result),
    pushCapped: async (k, v, cap, ttl) => void (await multi([["LPUSH", k, v], ["LTRIM", k, 0, cap - 1], ["EXPIRE", k, ttl]])),
  };
}

// ---- feedback written to the bot (the dialog's fallback link opens t.me/<bot>?start=feedback) ---------------------
// The alerts webhook (app/api/telegram) ignores plain text, so without this a message sent to the bot would reach no
// one. When FEEDBACK_CHAT_ID is set, a private chat's plain text (not a command) is forwarded to the owner's chat,
// at most BOT_LIMIT per chat per hour; "/start feedback" gets a one-line prompt. Nothing is stored except the
// hourly counter per chat id (key fb:bot:<chat id>, expires after an hour).
export const BOT_LIMIT = 5;
export const BOT_PROMPT = "Write your feedback in one message. It goes to the team.";
export const BOT_THANKS = "Thanks — sent.";
export const BOT_LIMITED = "Thanks. That is enough for this hour; write again later.";

interface BotStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, opts?: { exSeconds?: number; nx?: boolean }): Promise<boolean>;
}

/** Handles a bot update if it is feedback; returns true when handled (the caller then skips the alerts commands). */
export async function botFeedback(
  update: unknown,
  deps: { forward: FeedbackSend; reply: (chatId: string, text: string) => Promise<void>; store: BotStore; ownerChatId: string },
): Promise<boolean> {
  const msg = (update as { message?: { chat?: { id?: unknown; type?: unknown }; from?: { username?: unknown }; text?: unknown } } | null)?.message;
  const id = msg?.chat?.id;
  if ((typeof id !== "number" && typeof id !== "string") || msg?.chat?.type !== "private" || typeof msg.text !== "string") return false;
  const chat = String(id);
  if (chat === deps.ownerChatId) return false;
  const text = clean(msg.text).trim();
  if (/^\/start\s+feedback$/.test(text)) return void (await deps.reply(chat, BOT_PROMPT)), true;
  if (!text || text.startsWith("/")) return false;
  const key = `fb:bot:${chat}`;
  const n = Number((await deps.store.get(key)) ?? 0);
  if (n >= BOT_LIMIT) return void (await deps.reply(chat, BOT_LIMITED)), true;
  await deps.store.set(key, String(n + 1), { exSeconds: RATE_WINDOW_S });
  const user = typeof msg.from?.username === "string" && /^[A-Za-z0-9_]{5,32}$/.test(msg.from.username) ? `@${msg.from.username}` : `chat ${chat}`;
  await deps.forward([`<b>Feedback</b> · via bot`, "", escapeHtml(text.slice(0, MAX_MESSAGE)), "", `From: ${escapeHtml(user)}`].join("\n"));
  await deps.reply(chat, BOT_THANKS);
  return true;
}

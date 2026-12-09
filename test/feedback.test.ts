// Feedback (lib/feedback/, app/api/feedback): validation, honeypot, rate limits, wallet redaction, Telegram escaping,
// the Redis copy, the 503 path when nothing is configured, the bot forwarding and the client helpers.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BOT_LIMIT, BOT_PROMPT, BOT_THANKS, botFeedback, CONTACT_INVALID, escapeHtml, feedbackEnv, feedbackSender, GLOBAL_RATE_KEY, handleFeedback,
  MESSAGE_INVALID, parseFeedback, RATE_LIMIT, rateKey, STORE_CAP, STORE_KEY, STORE_TTL_S, telegramText, upstashFeedbackStore, type FeedbackStore,
} from "../lib/feedback/feedback";
import { syntheticKey } from "./synthetic";
import { browserFamily, FEEDBACK_HONEYPOT, isWalletPage, MAX_MESSAGE, redactPath, viewportBucket } from "../lib/feedback/shared";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NOW = Date.parse("2026-12-09T12:00:00Z");
const WALLET = syntheticKey("feedback/wallet-01");

function memStore() {
  const counters = new Map<string, number>();
  const lists = new Map<string, { items: string[]; ttl: number }>();
  const store: FeedbackStore = {
    incrWindow: async (k) => {
      const n = (counters.get(k) ?? 0) + 1;
      counters.set(k, n);
      return n;
    },
    pushCapped: async (k, v, cap, ttl) => {
      const l = lists.get(k) ?? { items: [], ttl };
      l.items = [v, ...l.items].slice(0, cap);
      l.ttl = ttl;
      lists.set(k, l);
    },
  };
  return { store, counters, lists };
}
const body = (over: Record<string, unknown> = {}) => ({ message: "The map legend is confusing", tags: ["confusing"], page: "/map/SOL", attachWallet: false, theme: "dark", viewport: "phone", browser: "safari", ...over });

describe("validation", () => {
  it("accepts a normal message and keeps only known fields", () => {
    const r = parseFeedback({ ...body({ contact: "@Sol_Trader", extra: "x", ip: "1.2.3.4" }) }, NOW, "abc1234");
    expect(r).toEqual({
      at: "2026-12-09T12:00:00.000Z", message: "The map legend is confusing", tags: ["confusing"], contact: "@sol_trader", page: "/map/SOL",
      theme: "dark", viewport: "phone", browser: "safari", commit: "abc1234",
    });
  });
  it("message: 5–2000 characters after trimming", () => {
    expect(parseFeedback(body({ message: "  abc  " }), NOW, null)).toBe(MESSAGE_INVALID);
    expect(parseFeedback(body({ message: "x".repeat(MAX_MESSAGE + 1) }), NOW, null)).toBe(MESSAGE_INVALID);
    expect(parseFeedback(body({ message: 42 }), NOW, null)).toBe(MESSAGE_INVALID);
    expect(typeof parseFeedback(body({ message: "x".repeat(MAX_MESSAGE) }), NOW, null)).toBe("object");
    expect(typeof parseFeedback(body({ message: "12345" }), NOW, null)).toBe("object");
  });
  it("strips control and bidi characters, keeps newlines", () => {
    const r = parseFeedback(body({ message: "line one\r\nline\u0000 two‮" }), NOW, null);
    expect(typeof r === "object" && r.message).toBe("line one\nline two");
  });
  it("tags: known ids only, at most four, in a fixed order", () => {
    const r = parseFeedback(body({ tags: ["like", "bug"] }), NOW, null);
    expect(typeof r === "object" && r.tags).toEqual(["bug", "like"]);
    expect(parseFeedback(body({ tags: ["bug", "spam"] }), NOW, null)).toBe("Invalid request.");
    expect(parseFeedback(body({ tags: "bug" }), NOW, null)).toBe("Invalid request.");
  });
  it("contact: optional; a Telegram name or an e-mail, else an error", () => {
    expect(typeof parseFeedback(body({ contact: "" }), NOW, null)).toBe("object");
    expect(parseFeedback(body({ contact: "not a contact" }), NOW, null)).toBe(CONTACT_INVALID);
    const r = parseFeedback(body({ contact: " Me@Example.com " }), NOW, null);
    expect(typeof r === "object" && r.contact).toBe("me@example.com");
  });
  it("unknown theme / viewport / browser become null; a bad page becomes /", () => {
    const r = parseFeedback(body({ theme: "neon", viewport: "watch", browser: "Mozilla/5.0 (full UA)", page: "javascript:alert(1)" }), NOW, null);
    expect(r).toMatchObject({ theme: null, viewport: null, browser: null, page: "/" });
  });
});

describe("wallet redaction", () => {
  it("the page is /w/[address] unless the box is ticked; query and hash are always dropped", () => {
    const off = parseFeedback(body({ page: `/w/${WALLET}?pos=abc#x`, attachWallet: false }), NOW, null);
    expect(typeof off === "object" && off.page).toBe("/w/[address]");
    const missing = parseFeedback(body({ page: `/w/${WALLET}`, attachWallet: undefined }), NOW, null);
    expect(typeof missing === "object" && missing.page).toBe("/w/[address]");
    const on = parseFeedback(body({ page: `/w/${WALLET}`, attachWallet: true }), NOW, null);
    expect(typeof on === "object" && on.page).toBe(`/w/${WALLET}`);
  });
  it("client helpers: redactPath, isWalletPage", () => {
    expect(redactPath(`/w/${WALLET}`)).toBe("/w/[address]");
    expect(redactPath(`/w/${WALLET}/x?y=1`)).toBe("/w/[address]/x");
    expect(redactPath("/map/SOL#top")).toBe("/map/SOL");
    expect(isWalletPage(`/w/${WALLET}`)).toBe(true);
    expect(isWalletPage("/wallets")).toBe(false);
  });
  it("viewport buckets and browser families", () => {
    expect([375, 640, 1023, 1440].map(viewportBucket)).toEqual(["phone", "tablet", "tablet", "desktop"]);
    expect(browserFamily("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1")).toBe("safari");
    expect(browserFamily("Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36")).toBe("chrome");
    expect(browserFamily("Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0")).toBe("edge");
    expect(browserFamily("Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0")).toBe("firefox");
    expect(browserFamily("curl/8.0")).toBe("other");
  });
});

describe("Telegram message", () => {
  it("escapes every user-supplied value (no HTML injection)", () => {
    const r = parseFeedback(body({ message: `<b>hi</b> & <a href="https://x.example">click</a>`, contact: "a<b@example.com" }), NOW, null);
    expect(r).toBe(CONTACT_INVALID);
    const ok = parseFeedback(body({ message: `<b>hi</b> & <a href="https://x.example">click</a> </code>` }), NOW, "abc1234");
    if (typeof ok !== "object") throw new Error("expected a record");
    const t = telegramText(ok);
    expect(t).toContain("&lt;b&gt;hi&lt;/b&gt; &amp; &lt;a href=\"https://x.example\"&gt;click&lt;/a&gt; &lt;/code&gt;");
    expect(t.startsWith("<b>Feedback</b> · Confusing\n")).toBe(true);
    // The only tags in the text are our own <b>…</b> header.
    expect(t.match(/<[^>]+>/g)).toEqual(["<b>", "</b>"]);
    expect(t).toContain("Page: /map/SOL");
    expect(t).toContain("dark · phone · safari · abc1234");
    expect(t).toContain("Contact: none");
    expect(escapeHtml("a&<>")).toBe("a&amp;&lt;&gt;");
  });
  it("the sender uses parse_mode HTML, no link previews, the configured chat", async () => {
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    const f = (async (url: string, init: RequestInit) => (calls.push({ url, body: JSON.parse(String(init.body)) }), new Response("{}", { status: 200 }))) as unknown as typeof fetch;
    await feedbackSender("123:TEST", "-100500", f)("<b>x</b>");
    expect(calls[0].url).toBe("https://api.telegram.org/bot123:TEST/sendMessage");
    expect(calls[0].body).toEqual({ chat_id: "-100500", text: "<b>x</b>", parse_mode: "HTML", disable_web_page_preview: true });
    const bad = (async () => new Response("no", { status: 400 })) as unknown as typeof fetch;
    await expect(feedbackSender("t", "1", bad)("x")).rejects.toThrow();
  });
});

describe("handleFeedback", () => {
  const ctx = (o: Partial<Parameters<typeof handleFeedback>[1]> = {}) => ({ ipHash: "ip1", now: NOW, commit: "abc1234", ...o });

  it("503 unconfigured when neither Telegram nor Redis is set", async () => {
    expect(await handleFeedback(body(), ctx())).toEqual({ status: 503, body: { ok: false, code: "unconfigured", error: expect.any(String) } });
  });
  it("sends to Telegram and stores a capped copy with its TTL", async () => {
    const sent: string[] = [];
    const m = memStore();
    const r = await handleFeedback(body(), ctx({ send: async (t) => void sent.push(t), store: m.store }));
    expect(r).toEqual({ status: 200, body: { ok: true } });
    expect(sent).toHaveLength(1);
    const l = m.lists.get(STORE_KEY)!;
    expect(l.ttl).toBe(STORE_TTL_S);
    expect(JSON.parse(l.items[0])).toMatchObject({ message: "The map legend is confusing", page: "/map/SOL", commit: "abc1234" });
    expect(STORE_CAP).toBe(500);
  });
  it("honeypot: answers ok, sends, stores and counts nothing", async () => {
    const send = vi.fn(async () => {});
    const m = memStore();
    const r = await handleFeedback(body({ [FEEDBACK_HONEYPOT]: "http://spam" }), ctx({ send, store: m.store }));
    expect(r.status).toBe(200);
    expect(send).not.toHaveBeenCalled();
    expect(m.lists.size).toBe(0);
    expect(m.counters.size).toBe(0);
  });
  it("invalid input: 400, nothing sent", async () => {
    const send = vi.fn(async () => {});
    const r = await handleFeedback(body({ message: "hey" }), ctx({ send }));
    expect(r).toEqual({ status: 400, body: { ok: false, code: "invalid", error: MESSAGE_INVALID } });
    expect(send).not.toHaveBeenCalled();
  });
  it("rate limit per IP hash, then a global hourly cap", async () => {
    const m = memStore();
    const send = vi.fn(async () => {});
    for (let i = 0; i < RATE_LIMIT; i++) expect((await handleFeedback(body(), ctx({ send, store: m.store }))).status).toBe(200);
    const r = await handleFeedback(body(), ctx({ send, store: m.store }));
    expect(r.status).toBe(429);
    expect(r.body).toMatchObject({ code: "rate_limited" });
    expect(m.counters.get(rateKey("ip1"))).toBe(RATE_LIMIT + 1);
    expect(send).toHaveBeenCalledTimes(RATE_LIMIT);
    const g = await handleFeedback(body(), ctx({ send, store: m.store, ipHash: "ip2", limits: { global: RATE_LIMIT } }));
    expect(g).toMatchObject({ status: 503, body: { code: "busy" } });
    expect(m.counters.get(GLOBAL_RATE_KEY)).toBe(RATE_LIMIT + 1);
  });
  it("one working sink is enough; both failing is 502", async () => {
    const m = memStore();
    const down = async () => {
      throw new Error("down");
    };
    expect((await handleFeedback(body(), ctx({ send: down, store: m.store }))).status).toBe(200);
    expect((await handleFeedback(body(), ctx({ send: async () => {}, store: { ...m.store, pushCapped: down } }))).status).toBe(200);
    expect(await handleFeedback(body(), ctx({ send: down }))).toMatchObject({ status: 502, body: { code: "failed" } });
  });
});

describe("env and the Upstash adapter", () => {
  it("Telegram needs the bot token and a valid FEEDBACK_CHAT_ID; Redis is the waitlist's database", () => {
    expect(feedbackEnv({})).toMatchObject({ telegram: null, redis: null });
    expect(feedbackEnv({ TELEGRAM_BOT_TOKEN: "t", FEEDBACK_CHAT_ID: "not-an-id" }).telegram).toBeNull();
    expect(feedbackEnv({ TELEGRAM_BOT_TOKEN: "t", FEEDBACK_CHAT_ID: "-1001234" }).telegram).toEqual({ botToken: "t", chatId: "-1001234" });
    expect(feedbackEnv({ UPSTASH_REDIS_REST_URL: "https://x.upstash.io", UPSTASH_REDIS_REST_TOKEN: "k" }).redis).toEqual({ url: "https://x.upstash.io", token: "k" });
    expect(feedbackEnv({ WAITLIST_REDIS_REST_URL: "https://w.upstash.io", WAITLIST_REDIS_REST_TOKEN: "w", UPSTASH_REDIS_REST_URL: "https://x.upstash.io", UPSTASH_REDIS_REST_TOKEN: "k" }).redis?.url).toBe("https://w.upstash.io");
  });
  it("pushCapped is LPUSH + LTRIM + EXPIRE in one MULTI/EXEC; errors throw", async () => {
    const sent: unknown[] = [];
    const f = (async (u: string, init: RequestInit) => {
      sent.push([u, JSON.parse(String(init.body))]);
      return new Response(JSON.stringify([{ result: 1 }, { result: "OK" }, { result: 1 }]), { status: 200 });
    }) as unknown as typeof fetch;
    await upstashFeedbackStore("https://x.upstash.io/", "k", f).pushCapped(STORE_KEY, "{}", STORE_CAP, STORE_TTL_S);
    expect(sent[0]).toEqual(["https://x.upstash.io/multi-exec", [["LPUSH", STORE_KEY, "{}"], ["LTRIM", STORE_KEY, 0, STORE_CAP - 1], ["EXPIRE", STORE_KEY, STORE_TTL_S]]]);
    const bad = (async () => new Response(JSON.stringify([{ result: 1 }, { error: "WRONGTYPE" }, { result: 1 }]), { status: 200 })) as unknown as typeof fetch;
    await expect(upstashFeedbackStore("https://x.upstash.io", "k", bad).pushCapped(STORE_KEY, "{}", 1, 1)).rejects.toThrow();
  });
});

describe("/api/feedback route", () => {
  const ENV = { ...process.env };
  const KEYS = ["TELEGRAM_BOT_TOKEN", "FEEDBACK_CHAT_ID", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "WAITLIST_REDIS_REST_URL", "WAITLIST_REDIS_REST_TOKEN", "VERCEL_GIT_COMMIT_SHA"];
  beforeEach(() => {
    vi.resetModules();
    for (const k of KEYS) delete process.env[k];
  });
  afterEach(() => {
    process.env = { ...ENV };
    vi.unstubAllGlobals();
  });
  const post = (b: unknown, origin: string | null = "http://localhost:3000", ip = "203.0.113.7") =>
    new Request("http://localhost:3000/api/feedback", {
      method: "POST",
      headers: { "content-type": "application/json", ...(origin ? { origin } : {}), "x-forwarded-for": ip },
      body: typeof b === "string" ? b : JSON.stringify(b),
    });

  it("unconfigured: 503 with code unconfigured, no outgoing request", async () => {
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    const route = await import("../app/api/feedback/route");
    const r = await route.POST(post(body()));
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ ok: false, code: "unconfigured" });
    expect(f).not.toHaveBeenCalled();
  });
  it("configured (Telegram only): origin check, size cap, success with the short commit, per-IP limit", async () => {
    process.env.TELEGRAM_BOT_TOKEN = "123:TEST";
    process.env.FEEDBACK_CHAT_ID = "42";
    process.env.VERCEL_GIT_COMMIT_SHA = "0123456789abcdef0123456789abcdef01234567";
    const texts: string[] = [];
    vi.stubGlobal("fetch", (async (_u: string, init: RequestInit) => (texts.push(JSON.parse(String(init.body)).text), new Response("{}", { status: 200 }))) as unknown as typeof fetch);
    const route = await import("../app/api/feedback/route");
    expect((await route.POST(post(body(), "https://evil.example"))).status).toBe(403);
    expect((await route.POST(post(body(), null))).status).toBe(403);
    expect((await route.POST(post("x".repeat(9000), undefined, "198.51.100.1"))).status).toBe(413);
    expect((await route.POST(post("{not json", undefined, "198.51.100.2"))).status).toBe(400);
    const ok = await route.POST(post(body({ page: `/w/${WALLET}` }), undefined, "198.51.100.3"));
    expect(ok.status).toBe(200);
    expect(texts[0]).toContain("Page: /w/[address]");
    expect(texts[0]).not.toContain(WALLET);
    expect(texts[0]).toContain("0123456");
    for (let i = 1; i < RATE_LIMIT; i++) expect((await route.POST(post(body(), undefined, "198.51.100.3"))).status).toBe(200);
    expect((await route.POST(post(body(), undefined, "198.51.100.3"))).status).toBe(429);
  });
  it("never logs bodies or contacts", () => {
    for (const f of ["app/api/feedback/route.ts", "lib/feedback/feedback.ts", "lib/feedback/shared.ts"]) expect(fs.readFileSync(path.join(ROOT, f), "utf8")).not.toMatch(/console\./);
  });
});

describe("bot feedback forwarding", () => {
  const mk = () => {
    const kv = new Map<string, string>();
    const forwarded: string[] = [];
    const replies: [string, string][] = [];
    const deps = {
      forward: async (t: string) => void forwarded.push(t),
      reply: async (c: string, t: string) => void replies.push([c, t]),
      store: { get: async (k: string) => kv.get(k) ?? null, set: async (k: string, v: string) => (kv.set(k, v), true) },
      ownerChatId: "42",
    };
    return { deps, forwarded, replies };
  };
  const upd = (text: string, chat: number | string = 7, type = "private", username?: string) => ({ message: { chat: { id: chat, type }, from: username ? { username } : {}, text } });

  it("forwards plain text from a private chat, escaped, and thanks the sender", async () => {
    const t = mk();
    expect(await botFeedback(upd("Add <BTC> & ETH", 7, "private", "sol_trader"), t.deps)).toBe(true);
    expect(t.forwarded[0]).toBe("<b>Feedback</b> · via bot\n\nAdd &lt;BTC&gt; &amp; ETH\n\nFrom: @sol_trader");
    expect(t.replies).toEqual([["7", BOT_THANKS]]);
  });
  it("prompts on /start feedback; leaves other commands, groups and the owner's chat to the alerts handler", async () => {
    const t = mk();
    expect(await botFeedback(upd("/start feedback"), t.deps)).toBe(true);
    expect(t.replies).toEqual([["7", BOT_PROMPT]]);
    expect(await botFeedback(upd("/status"), t.deps)).toBe(false);
    expect(await botFeedback(upd(`/start ${WALLET}_500`), t.deps)).toBe(false);
    expect(await botFeedback(upd("hello there", -100, "group"), t.deps)).toBe(false);
    expect(await botFeedback(upd("hello there", 42), t.deps)).toBe(false);
    expect(t.forwarded).toEqual([]);
  });
  it("at most BOT_LIMIT forwards per chat per hour", async () => {
    const t = mk();
    for (let i = 0; i < BOT_LIMIT + 2; i++) await botFeedback(upd(`message ${i}`), t.deps);
    expect(t.forwarded).toHaveLength(BOT_LIMIT);
  });
});

// M6 crossing logic and S1 Telegram flow with a fake store and a fake sender.
import { describe, expect, it } from "vitest";
import { clampThreshold, detectCrossings, HYSTERESIS } from "../lib/alerts/crossing";
import { handleUpdate, parseStartPayload, runAlerts, safeEqual, startPayload, telegramEnv, MAX_WALLETS_PER_CHAT, type Store } from "../lib/alerts/telegram";

describe("in-tab crossing logic", () => {
  const w = (d: number | null, liquidated = false) => [{ id: "a", label: "A", distance: d, liquidated }];
  it("one event per crossing, not per refresh", () => {
    let s = new Set<string>();
    let r = detectCrossings(w(0.2), 0.1, s);
    expect(r.events).toEqual([]);
    r = detectCrossings(w(0.08), 0.1, (s = r.next));
    expect(r.events.map((e) => e.kind)).toEqual(["below"]);
    for (const d of [0.07, 0.09, 0.08]) {
      r = detectCrossings(w(d), 0.1, (s = r.next));
      expect(r.events).toEqual([]);
    }
  });
  it("hysteresis: hovering at the line does not re-alert; a real recovery re-arms", () => {
    let r = detectCrossings(w(0.099), 0.1, new Set());
    expect(r.events.length).toBe(1);
    r = detectCrossings(w(0.1 + HYSTERESIS / 2), 0.1, r.next);
    expect(r.events).toEqual([]);
    r = detectCrossings(w(0.099), 0.1, r.next);
    expect(r.events).toEqual([]);
    r = detectCrossings(w(0.12), 0.1, r.next);
    expect(r.events.map((e) => e.kind)).toEqual(["recovered"]);
    r = detectCrossings(w(0.05), 0.1, r.next);
    expect(r.events.map((e) => e.kind)).toEqual(["below"]);
  });
  it("liquidated counts as below; unknown distance keeps state; closed positions drop", () => {
    expect(detectCrossings(w(null, true), 0.1, new Set()).events[0]).toMatchObject({ kind: "below", distance: null });
    expect(detectCrossings(w(null), 0.1, new Set(["a"])).next.has("a")).toBe(true);
    expect(detectCrossings([], 0.1, new Set(["a"])).next.size).toBe(0);
  });
  it("threshold clamp", () => {
    expect(clampThreshold(0)).toBe(0.5);
    expect(clampThreshold(99)).toBe(50);
    expect(clampThreshold(NaN)).toBe(10);
    expect(clampThreshold(7.25)).toBe(7.3);
  });
});

function fakeStore(): Store & { m: Map<string, string>; s: Map<string, Set<string>> } {
  const m = new Map<string, string>(), s = new Map<string, Set<string>>();
  return {
    m, s,
    get: async (k) => m.get(k) ?? null,
    set: async (k, v, o = {}) => (o.nx && m.has(k) ? false : (m.set(k, v), true)),
    del: async (k) => void m.delete(k),
    sadd: async (k, v) => void (s.get(k) ?? s.set(k, new Set()).get(k)!).add(v),
    srem: async (k, v) => void s.get(k)?.delete(v),
    smembers: async (k) => [...(s.get(k) ?? [])],
  };
}
const W1 = "A3sUdf2jPEPvp4y6ZsNJVy9NWt9NHRL8sLpL2YNykuK";
const upd = (chat: number, text: string) => ({ message: { chat: { id: chat }, text } });

describe("Telegram (S1)", () => {
  it("start payload round-trip, ≤ 64 chars, allowed charset", () => {
    const p = startPayload(W1, 7.5);
    expect(p.length).toBeLessThanOrEqual(64);
    expect(p).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(parseStartPayload(p)).toEqual({ wallet: W1, threshold: 0.075 });
    expect(parseStartPayload("nope")).toBeNull();
    expect(parseStartPayload(`${W1}_9999`)).toBeNull();
  });
  it("/start subscribes, caps wallets per chat, /stop removes", async () => {
    const store = fakeStore();
    const sent: string[] = [];
    const send = async (_c: string, t: string) => void sent.push(t);
    await handleUpdate(upd(1, `/start ${startPayload(W1, 10)}`), { store, send });
    expect(sent.at(-1)).toMatch(/Subscribed/);
    expect(await store.smembers("subs")).toEqual([`1:${W1}`]);
    const others = ["5Lz69BqV6uMgbVMStFPzDphTrWUG367GV191ehKL888Q", "5kQFLSrENo4SZn1r5LUcSBtRFnfKtxtn2zmUaKhZvHym", "8Mtzci2dVHHFe7kVkXFCt9NegD84scFwGLjUp1WRZzoH"];
    for (const o of others) await handleUpdate(upd(1, `/start ${startPayload(o, 10)}`), { store, send });
    expect((await store.smembers("subs")).length).toBe(MAX_WALLETS_PER_CHAT);
    expect(sent.at(-1)).toMatch(/already follows/);
    await handleUpdate(upd(1, "/stop"), { store, send });
    expect(await store.smembers("subs")).toEqual([]);
    expect(await handleUpdate(upd(1, "hello"), { store, send })).toBeNull();
  });
  it("worker: a threshold above the current distance sends exactly one message; no repeat within the dedupe window; recovery message once", async () => {
    const store = fakeStore();
    const sent: string[] = [];
    const send = async (_c: string, t: string) => void sent.push(t);
    await handleUpdate(upd(9, `/start ${startPayload(W1, 20)}`), { store, send });
    sent.length = 0;
    let d = 0.12;
    const read = async () => [{ id: "jup:x", label: "Jupiter SOL long", distance: d }];
    expect((await runAlerts({ store, send, read })).sent).toBe(1);
    expect(sent[0]).toMatch(/12\.0% to liquidation/);
    expect((await runAlerts({ store, send, read })).sent).toBe(0);
    d = 0.3;
    await runAlerts({ store, send, read });
    expect(sent.at(-1)).toMatch(/back above/);
    d = 0.1; // crosses again within the hour: dedupe key still set -> no message
    expect((await runAlerts({ store, send, read })).sent).toBe(0);
    store.m.delete("dedupe:9:jup:x"); // an hour later
    d = 0.3;
    await runAlerts({ store, send, read });
    d = 0.1;
    expect((await runAlerts({ store, send, read })).sent).toBe(1);
  });
  it("secrets compare and env gating", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual(null, "abc")).toBe(false);
    expect(telegramEnv({})).toBeNull();
    expect(telegramEnv({ TELEGRAM_BOT_TOKEN: "t", TELEGRAM_WEBHOOK_SECRET: "w", CRON_SECRET: "c", UPSTASH_REDIS_REST_URL: "u", UPSTASH_REDIS_REST_TOKEN: "r" })).not.toBeNull();
  });
});

describe("alert routes", () => {
  const ENV = { TELEGRAM_BOT_TOKEN: "t", TELEGRAM_WEBHOOK_SECRET: "whsecret", CRON_SECRET: "cronsecret", UPSTASH_REDIS_REST_URL: "https://redis.invalid", UPSTASH_REDIS_REST_TOKEN: "r" };
  it("404 when not configured; 401 on a wrong CRON_SECRET or webhook secret", async () => {
    const run = await import("../app/api/alerts/run/route");
    const hook = await import("../app/api/telegram/route");
    expect((await run.GET(new Request("http://x/api/alerts/run"))).status).toBe(404);
    const saved = { ...process.env };
    Object.assign(process.env, ENV);
    try {
      expect((await run.GET(new Request("http://x/api/alerts/run", { headers: { authorization: "Bearer wrong" } }))).status).toBe(401);
      expect((await hook.POST(new Request("http://x/api/telegram", { method: "POST", body: "{}", headers: { "x-telegram-bot-api-secret-token": "nope" } }))).status).toBe(401);
    } finally {
      for (const k of Object.keys(ENV)) if (!(k in saved)) delete process.env[k];
    }
  });
});

describe("H3: Telegram worker treats read errors as errors", () => {
  it("a venue that could not be read counts as an error; positions that were read are still checked", async () => {
    const store = fakeStore();
    const sent: string[] = [];
    const send = async (_c: string, t: string) => void sent.push(t);
    await handleUpdate(upd(9, `/start ${startPayload(W1, 20)}`), { store, send });
    sent.length = 0;
    const read = async () => ({ items: [{ id: "jup:x", label: "Jupiter SOL long", distance: 0.05 }], errors: ["Phoenix: HTTP 500"] });
    const r = await runAlerts({ store, send, read });
    expect(r.errors).toBe(1);
    expect(r.sent).toBe(1);
  });
});

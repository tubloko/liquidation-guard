// Alerts v2 (2026-12-09): tiers Watch → Danger → Imminent → Liquidated with per-protocol default lines, re-alerts
// when the distance halves, cool-downs, the per-chat hourly cap, recovery, the Telegram text (context line, network
// hint, plain-text safety) and the /threshold and /status commands. Fakes only: no network, no Telegram.
import { describe, expect, it, vi } from "vitest";
import type { Watched } from "../lib/alerts/crossing";
import {
  DEFAULT_LINE, DEFAULT_WHY, linesFor, parseTierState, protocolOf, REPEAT_COOLDOWN_MS, stepTiers, tabNotification, tierOf, watchLine, WORSE_COOLDOWN_MS, type TierState,
} from "../lib/alerts/tiers";
import {
  BUSY_LINE, CHAT_CAP_HARD, CHAT_CAP_SOFT, cleanLabel, composeMessage, handleUpdate, linesText, parseStartPayload, parseThresholdArg, runAlerts, startPayload, telegramSender, type Store,
} from "../lib/alerts/telegram";
import { isBusy } from "../lib/alerts/congestion";
import { AlertEngine } from "../lib/alerts/engine";
import { syntheticKey } from "./synthetic";

const W = syntheticKey("alerts/tiers-wallet");
const KAM = `kamino:${syntheticKey("alerts/tiers-obligation")}`;
const MFI = `marginfi:${syntheticKey("alerts/tiers-marginfi")}`;
const JUP = `jup:${syntheticKey("alerts/tiers-jup")}`;
const MIN = 60_000;
const at = (id: string, distance: number | null, extra: Partial<Watched> = {}): Watched => ({ id, label: "Pos", distance, ...extra });
const kinds = (r: { events: { kind: string; tier: string; worse?: boolean }[] }) => r.events.map((e) => (e.kind === "recovered" ? "recovered" : `${e.tier}${e.worse ? "+worse" : ""}`));

function memStore(): Store & { m: Map<string, string>; sets: number } {
  const m = new Map<string, string>(), s = new Map<string, Set<string>>();
  const store = {
    m,
    sets: 0,
    get: async (k: string) => m.get(k) ?? null,
    set: async (k: string, v: string, o: { nx?: boolean } = {}) => (store.sets++, o.nx && m.has(k) ? false : (m.set(k, v), true)),
    del: async (k: string) => void m.delete(k),
    sadd: async (k: string, v: string) => void (s.get(k) ?? s.set(k, new Set()).get(k)!).add(v),
    srem: async (k: string, v: string) => void s.get(k)?.delete(v),
    smembers: async (k: string) => [...(s.get(k) ?? [])],
  };
  return store;
}
async function sub(store: Store, chat: string, wallet: string, threshold: number | null) {
  await store.set(`sub:${chat}:${wallet}`, JSON.stringify({ chatId: chat, wallet, threshold, createdAt: 0 }));
  await store.sadd("subs", `${chat}:${wallet}`);
}

describe("default lines per protocol", () => {
  it("maps ids (with or without the cockpit's wallet prefix) to protocols and their lines", () => {
    expect(protocolOf(KAM)).toBe("kamino");
    expect(protocolOf(`${W}|${MFI}`)).toBe("marginfi");
    expect(protocolOf("phx:0:SOL-PERP")).toBe("phoenix");
    expect(protocolOf(JUP)).toBe("jupiter");
    expect(watchLine(KAM, null)).toBe(0.12);
    expect(watchLine(JUP, null)).toBe(0.1);
    expect(watchLine(KAM, 0.08)).toBe(0.08); // the user's own line wins
    expect(linesFor(0.12)).toEqual({ watch: 0.12, danger: 0.06, imminent: 0.03 });
  });
  it("every protocol has a line and a short reason (UI: ≤ 20 words a sentence)", () => {
    for (const [p, why] of Object.entries(DEFAULT_WHY)) {
      expect(DEFAULT_LINE[p as keyof typeof DEFAULT_LINE]).toBeGreaterThan(0);
      for (const sentence of why.split(/(?<=\.)\s/)) expect(sentence.split(/\s+/).length).toBeLessThanOrEqual(20);
    }
  });
  it("auto: an 11% Kamino position is on Watch, an 11% Jupiter position is not", () => {
    const r = stepTiers([at(KAM, 0.11), at(JUP, 0.11)], null, {}, 0);
    expect(r.events.map((e) => [e.id, e.tier, e.line])).toEqual([[KAM, "watch", 0.12]]);
  });
});

describe("tiers", () => {
  it("each tier is sent once per crossing, in order; liquidated once", () => {
    let s: TierState = {};
    const seq: string[][] = [];
    let t = 0;
    for (const d of [0.2, 0.09, 0.08, 0.045, 0.04, 0.02, 0.019, null]) {
      const r = stepTiers([at(JUP, d, { liquidated: d === null })], 0.1, s, (t += MIN));
      seq.push(kinds(r));
      s = r.next;
    }
    expect(seq).toEqual([[], ["watch"], [], ["danger"], [], ["imminent"], [], ["liquidated"]]);
  });
  it("a first look at a position deep in the red sends only its tier, not the ones above", () => {
    expect(kinds(stepTiers([at(JUP, 0.01)], 0.1, {}, 0))).toEqual(["imminent"]);
  });
  it("hysteresis: leaving a tier needs its line + 0.5 pp; a drop below the last alerted tier re-arms it, behind the cool-down", () => {
    expect(tierOf(0.052, false, linesFor(0.1), "danger")).toBe("danger");
    expect(tierOf(0.056, false, linesFor(0.1), "danger")).toBe("watch");
    let r = stepTiers([at(JUP, 0.049)], 0.1, {}, 0);
    expect(kinds(r)).toEqual(["danger"]);
    r = stepTiers([at(JUP, 0.052)], 0.1, r.next, 5 * MIN);
    expect(r.events).toEqual([]);
    r = stepTiers([at(JUP, 0.056)], 0.1, r.next, 10 * MIN); // back to Watch: silent
    expect(r.events).toEqual([]);
    r = stepTiers([at(JUP, 0.049)], 0.1, r.next, 15 * MIN); // Danger again within 30 min of the last Danger: held
    expect(r.events).toEqual([]);
    r = stepTiers([at(JUP, 0.049)], 0.1, r.next, REPEAT_COOLDOWN_MS + 1);
    expect(kinds(r)).toEqual(["danger"]);
  });
  it("re-alert when the distance halves inside a tier, at most every 15 min", () => {
    let r = stepTiers([at(JUP, 0.02)], 0.1, {}, 0);
    expect(kinds(r)).toEqual(["imminent"]);
    r = stepTiers([at(JUP, 0.009)], 0.1, r.next, 5 * MIN); // halved, but within the cool-down
    expect(r.events).toEqual([]);
    r = stepTiers([at(JUP, 0.009)], 0.1, r.next, WORSE_COOLDOWN_MS);
    expect(kinds(r)).toEqual(["imminent+worse"]);
    r = stepTiers([at(JUP, 0.006)], 0.1, r.next, WORSE_COOLDOWN_MS * 3); // not halved since the last alert (0.9%)
    expect(r.events).toEqual([]);
  });
  it("recovery: one line when back above the line, only after an alert was sent", () => {
    let r = stepTiers([at(JUP, 0.04)], 0.1, {}, 0);
    r = stepTiers([at(JUP, 0.2)], 0.1, r.next, MIN);
    expect(kinds(r)).toEqual(["recovered"]);
    expect(r.events[0].line).toBe(0.1);
    expect(stepTiers([at(JUP, 0.3)], 0.1, r.next, 2 * MIN).events).toEqual([]);
    // never alerted (held by the cool-down) -> no recovery either
    expect(stepTiers([at(JUP, 0.2)], 0.1, {}, 0).events).toEqual([]);
  });
  it("flapping at the line: one alert and one recovery per cool-down, then quiet until it has run", () => {
    let r = stepTiers([at(JUP, 0.09)], 0.1, {}, 0);
    const seq: string[][] = [kinds(r)];
    let t = 0;
    for (const d of [0.11, 0.09, 0.11, 0.09, 0.11]) {
      r = stepTiers([at(JUP, d)], 0.1, r.next, (t += 5 * MIN));
      seq.push(kinds(r));
    }
    expect(seq).toEqual([["watch"], ["recovered"], [], [], [], []]);
    r = stepTiers([at(JUP, 0.09)], 0.1, r.next, 5 * MIN + REPEAT_COOLDOWN_MS);
    expect(kinds(r)).toEqual(["watch"]);
  });
  it("unknown keeps the state, closed positions drop, an old safe entry is forgotten after the cool-down", () => {
    const r = stepTiers([at(JUP, 0.04)], 0.1, {}, 0);
    expect(stepTiers([at(JUP, null)], 0.1, r.next, MIN).next).toEqual(r.next);
    expect(stepTiers([], 0.1, r.next, MIN).next).toEqual({});
    const rec = stepTiers([at(JUP, 0.3)], 0.1, r.next, MIN).next;
    expect(Object.keys(stepTiers([at(JUP, 0.3)], 0.1, rec, REPEAT_COOLDOWN_MS + MIN).next)).toEqual([]);
  });
  it("a v1 state (array of ids below the single line) counts as Watch already sent", () => {
    const v1 = parseTierState(JSON.stringify([JUP]));
    expect(stepTiers([at(JUP, 0.08)], 0.1, v1, 0).events).toEqual([]);
    expect(kinds(stepTiers([at(JUP, 0.04)], 0.1, v1, 0))).toEqual(["danger"]);
    expect(parseTierState("not json")).toEqual({});
    expect(parseTierState(null)).toEqual({});
  });
  it("undo: an alert that could not be delivered is tried again at the next check", () => {
    const r = stepTiers([at(JUP, 0.04)], 0.1, {}, 0);
    const kept = { ...r.next, ...r.undo };
    expect(kinds(stepTiers([at(JUP, 0.04)], 0.1, kept, MIN))).toEqual(["danger"]);
  });
});

describe("in-tab engine uses the same tiers", () => {
  it("Watch then Danger in the tab; auto lines per protocol; notification text names the tier", () => {
    let clock = 0;
    const e = new AlertEngine(() => clock);
    const scope = (d: number) => [{ key: "all", setting: { on: true, pct: null }, items: [at(`${W}|${KAM}`, d, { label: "Kamino SOL / USDC", metric: "sol" })] }];
    expect(e.step(scope(0.2))).toEqual([]);
    const w = e.step(scope(0.11))[0].events[0];
    expect(w).toMatchObject({ tier: "watch", line: 0.12 });
    clock += MIN;
    const d = e.step(scope(0.05))[0].events[0];
    expect(d.tier).toBe("danger");
    expect(tabNotification(d)).toEqual({ title: "Danger: Kamino SOL / USDC", body: "SOL move to liquidation: 5.0% (Danger below 6%)." });
    clock += MIN;
    expect(tabNotification(e.step(scope(0.02))[0].events[0]).title).toBe("Liquidation imminent: Kamino SOL / USDC");
  });
});

describe("Telegram text", () => {
  const ev = { id: KAM, label: "Kamino SOL / USDC", kind: "below" as const, tier: "danger" as const, distance: 0.046, metric: "sol" as const, line: 0.12, price: { asset: "SOL", mark: 61.2, liq: 58.38 } };
  it("tier · position · wallet, then distance · mark · liq., the network hint, the link", () => {
    const t = composeMessage([ev], { wallet: W }, "https://example.org", new Set(["kamino"]));
    expect(t.split("\n")).toEqual([
      `🟠 Danger: Kamino SOL / USDC (${W.slice(0, 4)}…${W.slice(-4)})`,
      "4.6% SOL move to liquidation · SOL $61.20 · liq. $58.38",
      BUSY_LINE,
      `https://example.org/w/${W}?pos=${encodeURIComponent(KAM)}&act=add`,
    ]);
  });
  it("several events: most severe first, recovered last, blank line between", () => {
    const t = composeMessage([{ ...ev, kind: "recovered", tier: "safe", id: JUP, label: "Jupiter SOL long", distance: 0.2, metric: undefined, line: 0.1 }, { ...ev, tier: "imminent", worse: true, distance: 0.01 }], { wallet: W }, "https://example.org");
    const blocks = t.split("\n\n");
    expect(blocks[0]).toMatch(/^🔴 Liquidation imminent \(closer\): Kamino/);
    expect(blocks[1]).toBe(`✅ Back above 10%: Jupiter SOL long (${W.slice(0, 4)}…${W.slice(-4)}) · 20.0% to liquidation`);
  });
  it("labels cannot inject lines or direction overrides; messages go out as plain text", async () => {
    expect(cleanLabel("Kamino X\n/stop‮evil\u0000 Y")).toBe("Kamino X /stop evil Y");
    expect(cleanLabel("a".repeat(200))).toHaveLength(64);
    const t = composeMessage([{ ...ev, label: "<b>SOL</b>\nfake line" }], { wallet: W }, "https://example.org");
    expect(t.split("\n")[0]).toContain("<b>SOL</b> fake line");
    const fetchMock = vi.fn(async () => new Response("{}"));
    await telegramSender("T", fetchMock as never)("1", t);
    const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body).toEqual({ chat_id: "1", text: t, disable_web_page_preview: true }); // no parse_mode: nothing is interpreted
  });
  it("no price -> no price part; a buffer alert has none", () => {
    expect(composeMessage([{ ...ev, price: undefined, metric: "buffer", distance: 0.03 }], { wallet: W }).split("\n")[1]).toBe("health buffer 3.0%");
  });
});

describe("Telegram commands", () => {
  const upd = (chat: number, text: string) => ({ message: { chat: { id: chat }, text } });
  it("start payload: _a = defaults", () => {
    expect(startPayload(W, null)).toBe(`${W}_a`);
    expect(parseStartPayload(`${W}_a`)).toEqual({ wallet: W, threshold: null });
    expect(parseStartPayload(`${W}_b`)).toBeNull();
  });
  it("/threshold parses 0.5–50 % or auto, and nothing else", () => {
    expect(parseThresholdArg("8")).toBe(0.08);
    expect(parseThresholdArg("7.5%")).toBe(0.075);
    expect(parseThresholdArg("7,5")).toBe(0.075);
    expect(parseThresholdArg("auto")).toBeNull();
    for (const bad of ["", "0", "0.4", "51", "-3", "8; /stop", "1e2", "abc"]) expect(parseThresholdArg(bad)).toBeUndefined();
  });
  it("/threshold sets every wallet of the chat and re-evaluates from scratch; /status shows tiers and lines", async () => {
    const store = memStore();
    const sent: string[] = [];
    const send = async (_c: string, t: string) => void sent.push(t);
    await handleUpdate(upd(5, `/start ${startPayload(W, null)}`), { store, send });
    expect(sent[0]).toContain("Lines: Watch 10% (Jupiter Perps, Phoenix, GMTrade, Hyperliquid, Jupiter Lend), 12% (Kamino, marginfi)");
    expect(sent[0]).toContain("/threshold");
    await store.set(`armed:5:${W}`, "{}");
    await handleUpdate(upd(5, "/threshold 8"), { store, send });
    expect(sent.at(-1)).toBe("Lines for 1 wallet(s): Watch 8% · Danger 4% · Imminent 2%.");
    expect(JSON.parse(store.m.get(`sub:5:${W}`)!).threshold).toBe(0.08);
    expect(store.m.has(`armed:5:${W}`)).toBe(false);
    await handleUpdate(upd(5, "/threshold lots"), { store, send });
    expect(sent.at(-1)).toMatch(/^Send \/threshold 8/);
    expect(JSON.parse(store.m.get(`sub:5:${W}`)!).threshold).toBe(0.08);
    await handleUpdate(upd(5, "/threshold auto"), { store, send });
    expect(JSON.parse(store.m.get(`sub:5:${W}`)!).threshold).toBeNull();
    const status = vi.fn(async (w: string, t: number | null) => `${w.slice(0, 4)} line ${t}`);
    await handleUpdate(upd(5, "/status"), { store, send, status });
    expect(status).toHaveBeenCalledWith(W, null);
    expect(sent.at(-1)).toContain(`Lines: ${linesText(null)}.`);
    expect(await handleUpdate(upd(6, "/threshold 5"), { store, send })).toBe("No subscriptions in this chat.");
  });
});

describe("worker: cap, network hint, Redis writes", () => {
  it(`at most ${CHAT_CAP_SOFT} messages per chat per hour; Imminent may go on to ${CHAT_CAP_HARD}; held alerts go out later`, async () => {
    const store = memStore();
    const wallets = Array.from({ length: 3 }, (_, i) => syntheticKey(`alerts/cap-${i}`));
    for (const w of wallets) await sub(store, "7", w, 0.1);
    const sent: string[] = [];
    let clock = 10 * 3_600_000;
    // each wallet: 4 positions that cross Watch one after another, one per check
    const pos = (w: string, i: number) => `jup:${syntheticKey(`alerts/cap-pos-${w}-${i}`)}`;
    let crossed = 0;
    const read = async (w: string) => Array.from({ length: 4 }, (_, i) => at(pos(w, i), i < crossed ? 0.08 : 0.3));
    const run = () => runAlerts({ store, send: async (_c, t) => void sent.push(t), read, now: () => clock, concurrency: 1 });
    let capped = 0;
    for (crossed = 1; crossed <= 4; crossed++) {
      capped += (await run()).capped;
      clock += 5 * MIN;
    }
    expect(sent).toHaveLength(CHAT_CAP_SOFT); // 12 Watch crossings, 6 messages
    expect(capped).toBe(6);
    // an Imminent alert still goes out above the soft cap
    const urgentRead = async (w: string) => [at(pos(w, 0), w === wallets[0] ? 0.01 : 0.08), ...Array.from({ length: 3 }, (_, i) => at(pos(w, i + 1), 0.08))];
    await runAlerts({ store, send: async (_c, t) => void sent.push(t), read: urgentRead, now: () => clock, concurrency: 1 });
    expect(sent.at(-1)).toMatch(/Liquidation imminent/);
    expect(sent.length).toBe(CHAT_CAP_SOFT + 1);
    // an hour later the held Watch alerts are sent
    clock += 3_600_000;
    await runAlerts({ store, send: async (_c, t) => void sent.push(t), read: urgentRead, now: () => clock, concurrency: 1 });
    expect(sent.length).toBeGreaterThan(CHAT_CAP_SOFT + 1);
  });
  it("asks the network-fee check once per protocol per run, only for Kamino / marginfi messages", async () => {
    const store = memStore();
    const a = syntheticKey("alerts/busy-a"), b = syntheticKey("alerts/busy-b");
    await sub(store, "1", a, 0.1);
    await sub(store, "2", b, 0.1);
    const busy = vi.fn(async () => true);
    const sent: string[] = [];
    await runAlerts({ store, send: async (_c, t) => void sent.push(t), read: async () => [at(KAM, 0.04), at(JUP, 0.04)], busy });
    expect(busy).toHaveBeenCalledTimes(1);
    expect(busy).toHaveBeenCalledWith("kamino");
    expect(sent).toHaveLength(2);
    for (const t of sent) {
      const [kam, jup] = t.split("\n\n");
      expect(kam).toContain(BUSY_LINE);
      expect(jup).not.toContain(BUSY_LINE);
    }
    const quiet = vi.fn(async () => true);
    await runAlerts({ store: memStore(), send: async () => {}, read: async () => [at(JUP, 0.04)], busy: quiet });
    expect(quiet).not.toHaveBeenCalled();
    // a failing check sends the alert without the hint
    const store2 = memStore();
    await sub(store2, "3", a, 0.1);
    const out: string[] = [];
    await runAlerts({ store: store2, send: async (_c, t) => void out.push(t), read: async () => [at(MFI, 0.04)], busy: async () => Promise.reject(new Error("rpc down")) });
    expect(out[0]).not.toContain(BUSY_LINE);
  });
  it("busy = the 75th percentile of the per-slot fee floors reaches the app's own CU price", () => {
    const fees = (xs: number[]) => xs.map((prioritizationFee) => ({ prioritizationFee }));
    expect(isBusy(fees(Array(150).fill(0)), 50_000)).toBe(false);
    expect(isBusy(fees([...Array(100).fill(0), ...Array(50).fill(60_000)]), 50_000)).toBe(true);
    expect(isBusy(fees([...Array(120).fill(0), ...Array(30).fill(60_000)]), 50_000)).toBe(false);
    expect(isBusy(fees([1, 2]), 50_000)).toBeNull();
  });
  it("the stored state is written only when it changes; a failed send keeps the alert for the next check", async () => {
    const store = memStore();
    await sub(store, "1", W, 0.1);
    const read = async () => [at(JUP, 0.3)];
    await runAlerts({ store, send: async () => {}, read });
    const before = store.sets;
    await runAlerts({ store, send: async () => {}, read });
    expect(store.sets - before).toBe(1); // only the rotation cursor
    let fail = true;
    const sent: string[] = [];
    const send = async (_c: string, t: string) => {
      if (fail) throw new Error("telegram 502");
      sent.push(t);
    };
    const r1 = await runAlerts({ store, send, read: async () => [at(JUP, 0.04)] });
    expect(r1).toMatchObject({ sent: 0, errors: 1 });
    fail = false;
    expect((await runAlerts({ store, send, read: async () => [at(JUP, 0.04)] })).sent).toBe(1);
    expect(sent[0]).toMatch(/Danger/);
  });
});

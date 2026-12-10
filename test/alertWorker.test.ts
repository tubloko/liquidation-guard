// The Telegram worker under load: a time budget below maxDuration, bounded concurrency, a rotating start so the
// wallets left for the next run change, per-read time limits; borrow positions batched with discovery kept in the store.
import { afterEach, describe, expect, it, vi } from "vitest";
import { runAlerts, type Store } from "../lib/alerts/telegram";
import { DISCOVERY_TTL_MS, lendingBatch, MAX_DISCOVERIES_PER_RUN } from "../lib/alerts/lendingBatch";
import { rpcLendingIo } from "../lib/lending/io";
import type { LendingIo } from "@kroklabs/core/lending/wallet";
import { syntheticKey } from "./synthetic";

function memStore(): Store & { m: Map<string, string> } {
  const m = new Map<string, string>(), sets = new Map<string, Set<string>>();
  return {
    m,
    get: async (k) => m.get(k) ?? null,
    set: async (k, v, o) => (o?.nx && m.has(k) ? false : (m.set(k, v), true)),
    del: async (k) => void m.delete(k),
    sadd: async (k, v) => void (sets.get(k) ?? sets.set(k, new Set()).get(k)!).add(v),
    srem: async (k, v) => void sets.get(k)?.delete(v),
    smembers: async (k) => [...(sets.get(k) ?? [])],
  };
}
async function subscribe(store: Store, wallets: string[]) {
  for (const [i, w] of wallets.entries()) {
    await store.set(`sub:${i}:${w}`, JSON.stringify({ chatId: String(i), wallet: w, threshold: 0.1, createdAt: 0 }));
    await store.sadd("subs", `${i}:${w}`);
  }
}
const wallets = (n: number, tag: string) => Array.from({ length: n }, (_, i) => syntheticKey(`alerts/worker-${tag}-${i}`));

describe("alert worker: budget, concurrency, rotation", () => {
  it("stops starting wallets at the budget, leaves the rest for the next run, and starts there next time", async () => {
    const store = memStore();
    const ws = wallets(10, "budget");
    await subscribe(store, ws);
    let clock = 0;
    const seen: string[] = [];
    const read = async (w: string) => {
      seen.push(w);
      clock += 10; // each read "takes" 10 ms of the run's budget
      return { items: [], errors: [] };
    };
    const r1 = await runAlerts({ store, send: async () => {}, read, budgetMs: 35, concurrency: 1, now: () => clock });
    expect(r1).toMatchObject({ subs: 10, checked: 4, skipped: 6 });
    const first = [...seen];
    seen.length = 0;
    clock = 1_000;
    const r2 = await runAlerts({ store, send: async () => {}, read, budgetMs: 35, concurrency: 1, now: () => clock });
    expect(r2.checked).toBe(4);
    expect(seen.some((w) => first.includes(w))).toBe(false); // the next run continues with the wallets left over
    expect(Number(store.m.get("alerts:cursor"))).toBe(8);
  });
  it("reads at most `concurrency` wallets at once; a read past its time limit is an error, not 'no positions'", async () => {
    const store = memStore();
    await subscribe(store, wallets(8, "conc"));
    let active = 0, peak = 0;
    const read = async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return { items: [], errors: [] };
    };
    expect((await runAlerts({ store, send: async () => {}, read, concurrency: 3 })).checked).toBe(8);
    expect(peak).toBe(3);
    const slow = await runAlerts({ store, send: async () => {}, read: () => new Promise(() => {}), readTimeoutMs: 20, concurrency: 8 });
    expect(slow).toMatchObject({ checked: 0, errors: 8, sent: 0 });
  });
});

describe("alert worker: borrow positions batched, discovery kept in the store", () => {
  function chain() {
    const calls = { gpa: 0, tok: 0, gma: 0 };
    const io: LendingIo = {
      async gpa() {
        calls.gpa++;
        return [];
      },
      async tokenAccounts() {
        calls.tok++;
        return [];
      },
      async gma(keys) {
        calls.gma++;
        return keys.map(() => null);
      },
    };
    return { io, calls };
  }
  it("lists each wallet once per TTL (3 scans), reads all of them in one batch; a run within the TTL lists nothing", async () => {
    const store = memStore();
    const { io, calls } = chain();
    let t = 1_000_000;
    const b = lendingBatch(store, io, () => t);
    const ws = wallets(10, "batch");
    await b.prefetch(ws, t + 40_000);
    expect(calls.gpa + calls.tok).toBe(30);
    expect(b.stats).toEqual({ discovered: 10, reused: 0, notListed: 0 });
    expect((await b.lending(ws[0])).failed).toEqual({});
    t += 5 * 60_000;
    await b.prefetch(ws, t + 40_000);
    expect(calls.gpa + calls.tok).toBe(30);
    expect(b.stats).toEqual({ discovered: 0, reused: 10, notListed: 0 });
    t += DISCOVERY_TTL_MS;
    await b.prefetch(ws, t + 40_000);
    expect(calls.gpa + calls.tok).toBe(60);
  });
  it(`lists at most ${MAX_DISCOVERIES_PER_RUN} wallets per run; the others are an error this run ("not listed yet"), never "no positions"`, async () => {
    const store = memStore();
    const { io } = chain();
    const b = lendingBatch(store, io, () => 5);
    const ws = wallets(MAX_DISCOVERIES_PER_RUN + 5, "cap");
    await b.prefetch(ws, 1e9);
    expect(b.stats).toMatchObject({ discovered: MAX_DISCOVERIES_PER_RUN, notListed: 5 });
    await expect(b.lending(ws[ws.length - 1])).rejects.toThrow(/not listed yet/);
  });
  it("each lending RPC call on the server has its own time limit", async () => {
    const fetchMock = vi.fn((_u: string, init: RequestInit) => new Promise((_, rej) => init.signal!.addEventListener("abort", () => rej(init.signal!.reason))));
    vi.stubGlobal("fetch", fetchMock);
    const io = rpcLendingIo({ url: "https://rpc.invalid", timeoutMs: 30, retries: 0 });
    const t0 = Date.now();
    await expect(io.gma([syntheticKey("alerts/timeout")])).rejects.toBeTruthy();
    expect(Date.now() - t0).toBeLessThan(2_000);
  });
  afterEach(() => vi.unstubAllGlobals());
});

describe("health-buffer alerts (owner decision 2026-12-08)", () => {
  const W = syntheticKey("alerts/buffer-wallet");
  const id = `kamino:${syntheticKey("alerts/buffer-obligation")}`;
  const item = (distance: number | null, metric: "sol" | "buffer", liquidated = false) => ({ id, label: "Kamino JitoSOL / SOL", distance, metric, liquidated });
  it("a hedged position crossing the threshold fires once, says which metric fired, and recovers once", async () => {
    const store = memStore();
    await subscribe(store, [W]);
    const sent: string[] = [];
    let cur = [item(0.12, "buffer")];
    const run = () => runAlerts({ store, send: async (_c, t) => void sent.push(t), read: async () => cur });
    await run();
    expect(sent).toEqual([]);
    cur = [item(0.038, "buffer")];
    await run();
    await run(); // still below: no second message
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("Kamino JitoSOL / SOL");
    expect(sent[0]).toContain("Danger: Kamino JitoSOL / SOL");
    expect(sent[0]).toContain("health buffer 3.8%");
    cur = [item(0.2, "buffer")];
    await run();
    await run();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain("Back above 10%: Kamino JitoSOL / SOL");
    expect(sent[1]).toContain("health buffer 20.0%");
  });
  it("one position switching between the SOL move and the health buffer while below the line does not alert twice", async () => {
    const store = memStore();
    await subscribe(store, [W]);
    const sent: string[] = [];
    let cur = [item(0.041, "sol")];
    const run = () => runAlerts({ store, send: async (_c, t) => void sent.push(t), read: async () => cur });
    await run();
    expect(sent[0]).toContain("4.1% SOL move to liquidation");
    cur = [item(0.05, "buffer")];
    await run();
    cur = [item(0.03, "sol")];
    await run();
    expect(sent).toHaveLength(1);
  });
  it("in-tab: the same rows and engine (lendingWatched -> AlertEngine) fire once per crossing", async () => {
    const { AlertEngine } = await import("../lib/alerts/engine");
    const e = new AlertEngine();
    const scope = (d: number) => [{ key: "all", setting: { on: true, pct: 5 }, items: [item(d, "buffer")] }];
    expect(e.step(scope(0.08))).toEqual([]);
    const fired = e.step(scope(0.038));
    expect(fired[0].events).toEqual([{ id, label: "Kamino JitoSOL / SOL", kind: "below", tier: "watch", distance: 0.038, metric: "buffer", line: 0.05 }]);
    expect(e.step(scope(0.03))).toEqual([]);
    expect(e.step(scope(0.2))[0].events[0]).toMatchObject({ kind: "recovered", metric: "buffer" });
  });
});

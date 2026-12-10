// Multi-wallet layer: batched Jupiter reads, the Phoenix rate queue, access levels, the loader's scheduling and the
// merged (all-wallets) cockpit + what-if model. Real recorded fixtures where the math matters; fakes for I/O.
import { afterEach, describe, expect, it, vi } from "vitest";
import { RPC_KEY } from "../lib/settings/rpc";
import { Keypair } from "@solana/web3.js";
import { buildJupiterWallet } from "@kroklabs/core/jupiter/positions";
import { CUSTODIES, CUSTODY_SYMBOLS } from "@kroklabs/core/jupiter/constants";
import { PhoenixHttpError } from "../lib/phoenix/client";
import { parseTraderState, type PhoenixAccount } from "@kroklabs/core/phoenix/trader";
import { batchKeys, cachedPdas, GMA_MAX_ACCOUNTS, planJupiterBatches, readJupiterBatched, splitBatch, walletsPerCall } from "../lib/multi/batch";
import { RateQueue, rateLimitOf } from "../lib/multi/queue";
import { accessFor, canSignFor, forgetMine, nextStep, parseMine, recordConnection, viaFor } from "../lib/watchlist/access";
import { mergeWallets, ownerOf, scopedId, totals, venueIdOf, walletRows, type RowContext, type WalletData } from "../lib/multi/merge";
import { MultiWalletLoader, walletLoad, walletSummary } from "../lib/multi/loader";
import { evaluate, firstToDie, liquidationOrder, liqMove, whatIfFromJupiter } from "@kroklabs/core/risk-core/whatIf";
import type { WalletTag } from "../lib/watchlist/types";
import { fixtureData, jupiterFixtures, readFixture } from "./helpers";
import { b64ToBytes } from "@kroklabs/core/jupiter/bytes";

const fixtures = jupiterFixtures();
const owners = fixtures.map((f) => f.owner);
const randomOwners = (n: number) => Array.from({ length: n }, () => Keypair.generate().publicKey.toBase58());

/** Fake getMultipleAccounts over every fixture's accounts; custodies come from ONE fixture (one slot). */
function fixtureGma(custodySource = fixtures[0]) {
  const byKey = new Map<string, Uint8Array | null>();
  for (const f of fixtures) for (const [k, v] of Object.entries(f.accounts)) byKey.set(k, v ? b64ToBytes(v) : null);
  const custodyData = fixtureData(custodySource).slice(12);
  CUSTODY_SYMBOLS.forEach((s, i) => byKey.set(CUSTODIES[s], custodyData[i]));
  const calls: string[][] = [];
  const gma = async (keys: string[]) => {
    calls.push(keys);
    if (keys.length > GMA_MAX_ACCOUNTS) throw new Error("too many keys");
    return { slot: custodySource.slot, data: keys.map((k) => byKey.get(k) ?? null) };
  };
  return { gma, calls, custodyData };
}

describe("batched Jupiter reads (getMultipleAccounts, <= 100 accounts per call)", () => {
  it("plans whole wallets per call: 6 custodies + 7 x 12 PDAs = 90 accounts", () => {
    expect(walletsPerCall()).toBe(7);
    expect(planJupiterBatches(["a", "b", "a"])).toEqual([["a", "b"]]);
    const many = randomOwners(50);
    const plan = planJupiterBatches(many);
    expect(plan).toHaveLength(Math.ceil(50 / 7));
    expect(plan.flat()).toEqual(many);
    for (const chunk of plan) expect(batchKeys(chunk).length).toBeLessThanOrEqual(100);
    expect(batchKeys(plan[0]).length).toBe(90);
  });

  it("each wallet decoded from a batch equals its single-wallet read on the same accounts", async () => {
    const { gma, calls, custodyData } = fixtureGma();
    const chunks: number[] = [];
    const res = await readJupiterBatched(owners, gma, (r) => chunks.push(r.length), { nowSec: () => fixtures[0].nowSec });
    expect(calls).toHaveLength(Math.ceil(owners.length / 7));
    expect(chunks.reduce((a, b) => a + b, 0)).toBe(owners.length); // progressive: one callback per call
    for (const f of fixtures) {
      const r = res.find((x) => x.owner === f.owner)!;
      expect(r.ok).toBe(true);
      const single = buildJupiterWallet(f.owner, fixtures[0].slot, [...fixtureData(f).slice(0, 12), ...custodyData], fixtures[0].nowSec);
      expect(r.ok && r.wallet).toEqual(single);
    }
    expect(res.reduce((n, r) => n + (r.ok ? r.wallet.positions.length : 0), 0)).toBe(fixtures.reduce((n, f) => n + f.api.length, 0));
  });

  it("a failed call fails only its own wallets; a malformed wallet fails alone", async () => {
    const { gma } = fixtureGma();
    let n = 0;
    const flaky = async (keys: string[]) => (n++ === 0 ? Promise.reject(new Error("HTTP 429")) : gma(keys));
    const res = await readJupiterBatched(owners, flaky, () => {});
    expect(res.slice(0, 7).every((r) => !r.ok && r.error === "HTTP 429")).toBe(true);
    expect(res.slice(7).every((r) => r.ok)).toBe(true);

    // Swap two wallets' account data: seeds no longer match -> that wallet errors, the other wallet is still fine.
    const a = fixtures.find((f) => f.api.length)!, b = fixtures.find((f) => f.owner.startsWith("1111"))!;
    const data = [...fixtureData(a).slice(12), ...fixtureData(b).slice(0, 12), ...fixtureData(a).slice(0, 12)];
    const split = splitBatch([a.owner, b.owner], 1, [...fixtureData(a).slice(12), ...fixtureData(a).slice(0, 12), ...fixtureData(a).slice(0, 12)], a.nowSec);
    expect(split[0].ok).toBe(true);
    expect(split[1].ok).toBe(false);
    expect(() => splitBatch([a.owner], 1, data, a.nowSec)).toThrow(/account count/);
  });

  it("caches PDA derivation per owner", () => {
    expect(cachedPdas(owners[0])).toBe(cachedPdas(owners[0]));
  });
});

/** Fake clock: sleep advances time instantly. */
function fakeClock() {
  let t = 0;
  return { now: () => t, sleep: async (ms: number) => void (t += ms), advance: (ms: number) => (t += ms) };
}

describe("Phoenix request queue (<= 1 req/s, 429 backoff, dedupe)", () => {
  it("starts at most one request per second, in order", async () => {
    const c = fakeClock();
    const q = new RateQueue({ minGapMs: 1000, now: c.now, sleep: c.sleep });
    const starts: [string, number][] = [];
    const task = (k: string) => async () => (starts.push([k, c.now()]), k);
    const out = await Promise.all(["a", "b", "c", "d"].map((k) => q.run(k, task(k))));
    expect(out).toEqual(["a", "b", "c", "d"]);
    expect(starts.map((s) => s[0])).toEqual(["a", "b", "c", "d"]);
    for (let i = 1; i < starts.length; i++) expect(starts[i][1] - starts[i - 1][1]).toBeGreaterThanOrEqual(1000);
  });

  it("low-priority tasks (funding) wait behind every normal task (positions)", async () => {
    const c = fakeClock();
    const q = new RateQueue({ now: c.now, sleep: c.sleep });
    const order: string[] = [];
    const t = (k: string) => async () => void order.push(k);
    await Promise.all([q.run("phx:A", t("phx:A")), q.run("fund:A", t("fund:A"), undefined, { low: true }), q.run("phx:B", t("phx:B")), q.run("fund:B", t("fund:B"), undefined, { low: true }), q.run("phx:C", t("phx:C"))]);
    expect(order).toEqual(["phx:A", "phx:B", "phx:C", "fund:A", "fund:B"]);
  });

  it("dedupes identical keys while waiting or running", async () => {
    const c = fakeClock();
    const q = new RateQueue({ now: c.now, sleep: c.sleep });
    let runs = 0;
    const t = async () => ++runs;
    const [x, y] = await Promise.all([q.run("phx:A", t), q.run("phx:A", t)]);
    expect(x).toBe(1);
    expect(y).toBe(1);
    expect(runs).toBe(1);
    expect(await q.run("phx:A", t)).toBe(2); // a new request after the first finished runs again
  });

  it("on 429 the whole queue waits retry-after (or exponential backoff) and retries the task first", async () => {
    const c = fakeClock();
    const q = new RateQueue({ minGapMs: 1000, baseBackoffMs: 500, now: c.now, sleep: c.sleep });
    const starts: [string, number][] = [];
    let fails = 2;
    const a = q.run("a", async () => {
      starts.push(["a", c.now()]);
      if (fails-- > 0) throw new PhoenixHttpError(429, 3, "x");
      return "ok";
    });
    const b = q.run("b", async () => (starts.push(["b", c.now()]), "b"));
    expect(await a).toBe("ok");
    expect(await b).toBe("b");
    expect(starts.map((s) => s[0])).toEqual(["a", "a", "a", "b"]);
    expect(starts[1][1] - starts[0][1]).toBeGreaterThanOrEqual(3000); // retry-after 3 s > backoff 500 ms
    expect(starts[2][1] - starts[1][1]).toBeGreaterThanOrEqual(3000);
    expect(starts[3][1] - starts[2][1]).toBeGreaterThanOrEqual(1000);
    expect(q.limitedCount).toBe(2);
  });

  it("gives up after maxRetries 429s; other errors are not retried", async () => {
    const c = fakeClock();
    const q = new RateQueue({ maxRetries: 2, now: c.now, sleep: c.sleep });
    let n = 0;
    await expect(q.run("a", async () => (n++, Promise.reject(new PhoenixHttpError(429, null, "x"))))).rejects.toThrow(/429/);
    expect(n).toBe(3);
    let m = 0;
    await expect(q.run("b", async () => (m++, Promise.reject(new PhoenixHttpError(500, null, "x"))))).rejects.toThrow(/500/);
    expect(m).toBe(1);
    expect(rateLimitOf(new PhoenixHttpError(429, 2, "x"))).toEqual({ limited: true, retryAfterMs: 2000 });
    expect(rateLimitOf(new Error("x")).limited).toBe(false);
  });

  it("skips aborted tasks and clear() rejects the waiting ones", async () => {
    const c = fakeClock();
    const q = new RateQueue({ now: c.now, sleep: c.sleep });
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(q.run("x", async () => 1, ctrl.signal)).rejects.toThrow(/aborted/);
    const p1 = q.run("1", async () => 1);
    const p2 = q.run("2", async () => 2);
    q.clear();
    await expect(p1).resolves.toBe(1); // already started
    await expect(p2).rejects.toThrow(/cancelled/);
  });
});

describe("access levels: active / mine / watch-only (no signMessage)", () => {
  const [A, B, C] = owners;
  it("records connections and derives access + extension", () => {
    let m = parseMine(null);
    m = recordConnection(m, A, "Phantom", 1000);
    m = recordConnection(m, B, "Solflare", 2000);
    expect(recordConnection(m, B, "Solflare", 2500)).toBe(m); // unchanged within a minute
    expect(accessFor(A, A, m)).toBe("active");
    expect(accessFor(B, A, m)).toBe("mine");
    expect(accessFor(C, A, m)).toBe("watch");
    expect(accessFor(A, null, m)).toBe("mine");
    expect(viaFor(B, A, "Phantom", m)).toBe("Solflare");
    expect(viaFor(A, A, "Backpack", m)).toBe("Backpack");
    expect(viaFor(C, A, "Phantom", m)).toBeUndefined();
    expect(parseMine(JSON.stringify(m))).toEqual(m);
    expect(parseMine('{"nope":{"via":"x"},"' + A + '":"bad"}')).toEqual({});
    expect(parseMine("[1,2]")).toEqual({});
    expect(accessFor(A, null, forgetMine(m, A))).toBe("watch");
  });

  it("signing is offered only for the adapter's current account", () => {
    expect(canSignFor(A, A)).toBe(true);
    expect(canSignFor(A, B)).toBe(false);
    expect(canSignFor(A, null)).toBe(false);
  });

  it("next step for acting on a wallet", () => {
    const installed = ["Phantom", "Solflare"];
    expect(nextStep("active", true, "Phantom", "Phantom", installed)).toBe("sign");
    expect(nextStep("watch", true, undefined, "Phantom", installed)).toBe("connect");
    expect(nextStep("mine", true, "Phantom", "Phantom", installed)).toBe("switch-account");
    expect(nextStep("mine", true, "Solflare", "Phantom", installed)).toBe("switch-wallet");
    expect(nextStep("mine", false, "Solflare", undefined, installed)).toBe("switch-wallet");
    expect(nextStep("mine", true, "Backpack", "Phantom", installed)).toBe("switch-account"); // not installed: pick in the live one
    expect(nextStep("mine", false, undefined, undefined, installed)).toBe("connect");
  });
});

// ---- merged cockpit -----------------------------------------------------------------------------------------------
const upnl: Record<string, number> = Object.fromEntries(
  (readFixture("phoenix", "markets-upnl.json") as { symbol: string; riskFactors: { upnlBps: number } }[]).map((m) => [m.symbol, m.riskFactors.upnlBps / 1e4]),
);
const phx = (i: number): PhoenixAccount => {
  const raw = readFixture("phoenix", `trader-state-${i}.json`);
  return parseTraderState(raw, raw.authority, upnl);
};
const tag = (address: string, i: number): WalletTag => ({ address, color: "#8fb0ff", label: `W${i}`, access: "watch" });

function sampleWallets() {
  // Real Jupiter reads; Phoenix fixtures attached to the first two wallets, the SAME trader state on both, so their
  // Phoenix position ids collide unless scoped by wallet.
  return fixtures.map((f, i) => {
    const data: WalletData = { jup: buildJupiterWallet(f.owner, f.slot, fixtureData(f), f.nowSec) };
    if (i < 2) data.phx = phx(3);
    return { address: f.owner, data, tag: tag(f.owner, i) };
  });
}
const marks = { SOL: 140, BTC: 90_000, ETH: 3_000 };
const ctx: RowContext = { marks, rates: {}, maps: {} };

describe("combined cockpit (all wallets)", () => {
  const ws = sampleWallets();
  const all = mergeWallets(ws, ctx);

  it("tags every row with its wallet and keeps position ids unique across wallets", () => {
    expect(new Set(all.rows.map((r) => r.id)).size).toBe(all.rows.length);
    expect(new Set(all.whatIf.map((p) => p.id)).size).toBe(all.whatIf.length);
    for (const r of all.rows) {
      expect(r.wallet?.address).toBe(r.owner);
      expect(ownerOf(r.id)).toBe(r.owner);
      expect(scopedId(r.owner, venueIdOf(r.id))).toBe(r.id);
    }
    const phxIds = all.rows.filter((r) => r.venue === "phoenix").map((r) => venueIdOf(r.id));
    expect(phxIds.length).toBeGreaterThan(0);
    expect(new Set(phxIds).size).toBe(phxIds.length / 2); // same venue id in two wallets, two distinct rows
    for (const p of all.whatIf) expect(all.tags[p.id].address).toBe(ownerOf(p.id));
  });

  it("totals of the combined view equal the sum of the single-wallet views", () => {
    const t = totals(all.rows);
    const singles = ws.map((w) => totals(mergeWallets(ws, ctx, w.address).rows));
    expect(t.positions).toBe(singles.reduce((n, s) => n + s.positions, 0));
    expect(t.size).toBeCloseTo(singles.reduce((n, s) => n + s.size, 0), 6);
    expect(t.wallets).toBe(singles.filter((s) => s.positions > 0).length);
    const closest = singles.map((s) => s.closest?.distance).filter((d): d is number => d != null);
    expect(t.closest?.distance).toBe(Math.min(...closest));
    // And each wallet's rows equal walletRows() on that wallet alone (the single-wallet view).
    for (const w of ws) expect(mergeWallets(ws, ctx, w.address).rows).toEqual(walletRows(w.address, w.data, ctx, w.tag).sort((a, b) => (a.distance ?? Infinity) - (b.distance ?? Infinity)));
  });

  it("merged what-if slider: order of death and first-to-die span all wallets", () => {
    const sol = all.whatIf.filter((p) => p.underlying === "SOL");
    const solOwners = new Set(sol.map((p) => ownerOf(p.id)));
    expect(solOwners.size).toBeGreaterThan(1);
    // Each position evaluates exactly as in its single-wallet slider.
    for (const p of sol) {
      const w = ws.find((x) => x.address === ownerOf(p.id))!;
      const jp = w.data.jup!.positions.find((x) => `jup:${x.pubkey}` === venueIdOf(p.id));
      if (jp) expect(evaluate(p, -0.1)).toEqual({ ...evaluate(whatIfFromJupiter(jp, marks.SOL), -0.1), id: p.id });
    }
    // A deep move liquidates positions of several wallets, sorted by how far the price had to travel.
    const longs = sol.filter((p) => p.side === "long" && liqMove(p) !== null && liqMove(p)! > -0.9);
    const deep = Math.min(...longs.map((p) => liqMove(p)!)) - 0.001;
    const dead = liquidationOrder(sol, deep);
    expect(dead.length).toBe(longs.length);
    expect(new Set(dead.map((p) => ownerOf(p.id))).size).toBe(new Set(longs.map((p) => ownerOf(p.id))).size);
    for (let i = 1; i < dead.length; i++) expect(Math.abs(liqMove(dead[i])!)).toBeGreaterThanOrEqual(Math.abs(liqMove(dead[i - 1])!));
    const first = firstToDie(sol, "down")!;
    expect(first.p.id).toBe(dead[0].id);
    // Per wallet, the first to die is never closer than the combined first.
    for (const o of solOwners) {
      const f = firstToDie(sol.filter((p) => ownerOf(p.id) === o), "down");
      if (f) expect(Math.abs(f.move)).toBeGreaterThanOrEqual(Math.abs(first.move));
    }
  });
});

// ---- loader -------------------------------------------------------------------------------------------------------
describe("multi-wallet loader", () => {
  const tick = () => new Promise((r) => setTimeout(r, 0));
  function setup(o: { gmaFails?: boolean; apiFails?: boolean; phxFail?: (a: string) => boolean } = {}) {
    const { gma } = fixtureGma();
    const c = fakeClock();
    const queue = new RateQueue({ minGapMs: 1000, now: c.now, sleep: c.sleep });
    const seen = { gma: 0, api: [] as string[], phx: [] as string[], funding: [] as string[] };
    const loader = new MultiWalletLoader({
      gma: async (k) => (seen.gma++, o.gmaFails ? Promise.reject(new Error("HTTP 503")) : gma(k)),
      jupiterApi: async (a) => {
        seen.api.push(a);
        if (o.apiFails) throw new Error("api down");
        return { source: "api", slot: null, nowSec: 0, positions: [], custodies: {}, samples: {} };
      },
      phoenix: async (a) => {
        seen.phx.push(a);
        if (o.phxFail?.(a)) throw new PhoenixHttpError(500, null, "x");
        return { authority: a, slot: 1, subaccounts: [], positions: [] };
      },
      funding: async (a) => (seen.funding.push(a), []),
      queue,
      now: c.now,
    });
    return { loader, seen, c };
  }

  it("loads every wallet: one gma per 7 wallets, one queued Phoenix read + funding per wallet", async () => {
    const { loader, seen } = setup();
    const states: string[] = [];
    loader.subscribe(() => states.push(walletLoad(loader.get(owners[0])).load));
    loader.setWallets(owners);
    await loader.refresh();
    expect(seen.gma).toBe(Math.ceil(owners.length / 7)); // refresh() while setWallets' read is in flight: deduped
    expect(seen.phx.length).toBe(owners.length);
    expect(new Set(seen.phx)).toEqual(new Set(owners));
    expect(new Set(seen.funding)).toEqual(new Set(owners));
    for (const a of owners) expect(walletLoad(loader.get(a)).load).toBe("ready");
    expect(states).toContain("loading");
  });

  it("falls back to perps-api per wallet when the batched call fails; errors are per wallet", async () => {
    const { loader, seen } = setup({ gmaFails: true, phxFail: (a) => a === owners[1] });
    loader.setWallets(owners.slice(0, 3));
    await tick();
    await loader.refresh(owners.slice(0, 3));
    expect(new Set(seen.api)).toEqual(new Set(owners.slice(0, 3)));
    expect(walletLoad(loader.get(owners[0])).load).toBe("ready");
    const l1 = walletLoad(loader.get(owners[1]));
    expect(l1.load).toBe("stale"); // Jupiter answered, Phoenix failed: rows shown, flagged
    expect(l1.error).toMatch(/Phoenix/);

    const bad = setup({ gmaFails: true, apiFails: true, phxFail: () => true });
    bad.loader.setWallets([owners[0]]);
    await bad.loader.refresh([owners[0]]);
    const l = walletLoad(bad.loader.get(owners[0]));
    expect(l.load).toBe("error");
    expect(l.error).toMatch(/HTTP 503; API fallback: api down/);
  });

  it("keeps the last good data when a later refresh fails (stale) and summarises from rows", async () => {
    let fail = false;
    const { gma } = fixtureGma();
    const c = fakeClock();
    const loader = new MultiWalletLoader({
      gma: (k) => (fail ? Promise.reject(new Error("HTTP 429")) : gma(k)),
      jupiterApi: () => Promise.reject(new Error("api down")),
      phoenix: async (a) => ({ authority: a, slot: 1, subaccounts: [], positions: [] }),
      funding: async () => [],
      queue: new RateQueue({ now: c.now, sleep: c.sleep }),
      now: c.now,
    });
    const f = fixtures.find((x) => x.api.length)!;
    await loader.refresh([f.owner]);
    fail = true;
    await loader.refresh([f.owner]);
    const s = loader.get(f.owner);
    expect(s.jup.data?.positions.length).toBe(f.api.length);
    expect(walletLoad(s).load).toBe("stale");
    const rows = walletRows(f.owner, { jup: s.jup.data, phx: s.phx.data }, ctx);
    const sum = walletSummary(s, rows);
    expect(sum.positions).toBe(f.api.length);
    expect(sum.sizeUsd).toBeCloseTo(rows.reduce((n, r) => n + r.sizeUsd, 0), 6);
  });

  it("walletLoad: queued, loading, partial (one venue in), error", () => {
    expect(walletLoad({ jup: {}, phx: {} }).load).toBe("queued");
    expect(walletLoad({ jup: { inflight: true }, phx: { queued: true } }).load).toBe("loading");
    const partial = walletLoad({ jup: { data: { source: "chain", slot: 1, nowSec: 0, positions: [], custodies: {}, samples: {} }, at: 1 }, phx: { queued: true } });
    expect(partial).toMatchObject({ load: "ready", pending: "Phoenix" });
    expect(walletLoad({ jup: { error: "x" }, phx: { error: "y" } }).load).toBe("error");
  });
});

// ---- bring-your-own RPC routing (browser path, with window/localStorage/fetch stubbed) -----------------------------

describe("own RPC: browser reads go to the saved URL first, /api/rpc on failure", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const stub = (saved: string | null, answer: (url: string) => Response | Promise<Response>) => {
    const store: Record<string, string> = saved ? { [RPC_KEY]: saved } : {};
    const events: string[] = [];
    vi.stubGlobal("window", { dispatchEvent: (e: CustomEvent) => (events.push(String(e.detail)), true) });
    vi.stubGlobal("localStorage", { getItem: (k: string) => store[k] ?? null });
    vi.stubGlobal("CustomEvent", class { constructor(public type: string, public init?: { detail?: unknown }) {} get detail() { return this.init?.detail; } });
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => (urls.push(url), answer(url)));
    return { urls, events };
  };
  const ok = (v: unknown) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: v }), { status: 200 });

  it("uses the saved https URL directly (never /api/rpc) when it answers", async () => {
    const { rpc } = await import("../lib/rpc/client");
    const s = stub("https://rpc.example.com/KEY", () => ok(42));
    expect(await rpc("getSlot", [])).toBe(42);
    expect(s.urls).toEqual(["https://rpc.example.com/KEY"]);
  });

  it("falls back to /api/rpc when the own RPC fails, and says so", async () => {
    const { rpc, rpcRoute } = await import("../lib/rpc/client");
    const s = stub("https://rpc.example.com/KEY", (url) => (url.startsWith("https://rpc.example.com") ? new Response("", { status: 401 }) : ok(7)));
    expect(await rpc("getSlot", [], { retries: 0 })).toBe(7);
    expect(s.urls[0]).toBe("https://rpc.example.com/KEY");
    expect(s.urls.at(-1)).toBe("/api/rpc");
    expect(rpcRoute()).toBe("fallback");
  });

  it("ignores an invalid saved value (http, credentials) and uses /api/rpc", async () => {
    const { rpc } = await import("../lib/rpc/client");
    const s = stub("http://rpc.example.com/KEY", () => ok(1));
    await rpc("getSlot", []);
    expect(s.urls).toEqual(["/api/rpc"]);
  });

  it("error messages never contain the URL", async () => {
    const { rpc } = await import("../lib/rpc/client");
    stub("https://rpc.example.com/SECRET", () => new Response("", { status: 500 }));
    const e = await rpc("getSlot", [], { retries: 0 }).catch((x: Error) => x);
    expect(String(e)).not.toMatch(/SECRET|example/);
  });
});

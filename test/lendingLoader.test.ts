// Per-wallet lending loader scheduling (lib/lending/loader.ts) and the cockpit's lending rows (lib/lending/rows.ts):
// discovery only every 5 min, one batched read per refresh for all wallets, no two refreshes at once, last good data
// kept (and turned Unknown once stale), per-protocol failures visible.
import { describe, expect, it } from "vitest";
import { LendingLoader, DISCOVERY_MS } from "../lib/lending/loader";
import { closestLending, lendingCardState, lendingRows, lendingTotals, lendingWatched, STALE_LENDING_NOTE } from "../lib/lending/rows";
import type { Filter, LendingIo } from "../lib/lending/wallet";
import * as K from "../lib/lending/kamino";
import { syntheticKey } from "./synthetic";

const A = syntheticKey("lending/loader-a");
const B = syntheticKey("lending/loader-b");

/** A chain with no lending accounts at all: every wallet discovers nothing and reads to an empty list. */
function emptyIo(obligation?: string) {
  const calls = { gpa: 0, tok: 0, gma: 0 };
  let failGma = false;
  let gate: Promise<void> | null = null;
  const io: LendingIo & { count: typeof calls } = {
    count: calls,
    async gpa(p: string, _f: Filter[]) {
      calls.gpa++;
      return obligation && p === K.KLEND_PROGRAM ? [{ pubkey: obligation, data: new Uint8Array() }] : [];
    },
    async tokenAccounts() {
      calls.tok++;
      return [];
    },
    async gma(keys: string[]) {
      calls.gma++;
      if (gate) await gate;
      if (failGma) throw new Error("HTTP 503");
      return keys.map(() => null);
    },
  };
  return { io, calls, failGma: (v: boolean) => (failGma = v), hold: (p: Promise<void> | null) => (gate = p) };
}

describe("lending loader", () => {
  it("discovers each wallet once, then only every 5 min; every refresh is one batched read for all wallets", async () => {
    let now = 1_000_000;
    const f = emptyIo();
    const l = new LendingLoader({ io: f.io, now: () => now });
    l.setWallets([A, B]);
    await l.settle();
    // per wallet: Kamino gPA + marginfi gPA + token accounts
    expect(f.calls).toMatchObject({ gpa: 4, tok: 2 });
    expect(l.get(A).data).toEqual({ positions: [], depositOnly: 0, failed: {} });
    const g0 = { ...f.calls };
    now += 20_000;
    await l.refresh();
    await l.settle();
    expect(f.calls.gpa).toBe(g0.gpa);
    expect(f.calls.tok).toBe(g0.tok);
    expect(l.lastCalls).toMatchObject({ gpa: 0, tok: 0, wallets: 2 });
    now += DISCOVERY_MS;
    await l.refresh();
    await l.settle();
    expect(f.calls.gpa).toBe(g0.gpa + 4);
    // retry re-discovers that wallet at once
    await l.retry(A);
    await l.settle();
    expect(f.calls.gpa).toBe(g0.gpa + 6);
  });

  it("never runs two refreshes at once: wallets asked for meanwhile are read right after", async () => {
    const f = emptyIo();
    const l = new LendingLoader({ io: f.io });
    let release!: () => void;
    f.hold(new Promise<void>((r) => (release = r)));
    l.setWallets([A]);
    const first = l.refresh([A]);
    const second = l.refresh([B]);
    expect(second).toBe(first);
    release();
    f.hold(null);
    await l.settle();
    expect(l.get(B).data).toBeDefined();
  });

  it("a failed read keeps the last data with the error; past 60 s its rows turn Unknown", async () => {
    let now = 5_000_000;
    const f = emptyIo(syntheticKey("lending/loader-obligation")); // an account to read (it reads back as closed)
    const l = new LendingLoader({ io: f.io, now: () => now });
    l.setWallets([A]);
    await l.settle();
    f.failGma(true);
    now += 30_000;
    await l.refresh();
    await l.settle();
    expect(l.get(A).error).toMatch(/503/);
    expect(l.get(A).data).toBeDefined();
    const s = { data: { positions: [pos(0.2)], depositOnly: 0, failed: {} }, at: now - 70_000, error: "HTTP 503" };
    const rows = lendingRows(A, s, now);
    expect(rows[0].state).toBe("unknown");
    expect(rows[0].notes).toContain(STALE_LENDING_NOTE);
    expect(lendingRows(A, { ...s, at: now - 10_000 }, now)[0].state).toBe("safe");
  });
});

const pos = (distance: number | null, over: object = {}) => ({
  id: `kamino:${syntheticKey(`lending/loader-pos-${distance}`)}`, protocol: "kamino" as const, account: "x", market: "Main market",
  collateral: [{ mint: "m", symbol: "SOL", amount: 1, usd: 100, sol: true }], debt: [{ mint: "u", symbol: "USDC", amount: 50, usd: 50, sol: false }],
  collateralUsd: 100, debtUsd: 50, health: 1.5, buffer: 1 / 3, ltv: 0.5, liqLtv: 0.75, trigger: (distance === null ? "hedged" : "sol-down") as "hedged" | "sol-down",
  solPrice: 100, liqPrice: distance === null ? null : 100 * (1 - distance), distance, state: (distance === null || distance >= 0.1 ? "safe" : "risk") as "safe" | "risk",
  priceAgeS: 5, exposure: null, notes: [], ...over,
});

describe("lending rows", () => {
  it("closest by SOL distance only (hedged positions have none); totals skip unpriced numbers", () => {
    const rows = lendingRows(A, { data: { positions: [pos(0.3), pos(null), pos(0.07)], depositOnly: 0, failed: {} }, at: 1 }, 2);
    expect(closestLending(rows)?.distance).toBe(0.07);
    expect(rows.every((r) => r.rowId.startsWith(`${A}|kamino:`))).toBe(true);
    const t = lendingTotals([...rows, { ...rows[0], debtUsd: NaN, rowId: "u" }]);
    expect(t).toMatchObject({ debtUsd: 150, collateralUsd: 300, positions: 4, unpriced: 1, wallets: 1 });
  });
  it("alerts watch the SOL distance; hedged and unknown carry none; past the threshold is liquidated", () => {
    const [sol, hedged] = lendingRows(A, { data: { positions: [pos(0.04), pos(null)], depositOnly: 0, failed: {} }, at: 1 }, 2);
    expect(lendingWatched(sol)).toMatchObject({ distance: 0.04, liquidated: false, label: "Kamino SOL / USDC" });
    expect(lendingWatched(hedged).distance).toBeNull();
    expect(lendingWatched({ ...sol, trigger: "past", distance: 0, state: "liquidated" }).liquidated).toBe(true);
    expect(lendingWatched({ ...sol, state: "unknown" }).distance).toBeNull();
  });
  it("card state names the protocol that failed and for how many wallets", () => {
    const ok = { data: { positions: [], depositOnly: 0, failed: {} }, at: 1 };
    const bad = { data: { positions: [], depositOnly: 0, failed: { jlend: "HTTP 429" } }, at: 1 };
    expect(lendingCardState([ok, ok], 2).problem).toBeNull();
    expect(lendingCardState([ok, bad], 2)).toMatchObject({ failed: { jlend: 1 }, problem: "Jupiter Lend could not be read for 1 of 2 wallets" });
    expect(lendingCardState([{ error: "HTTP 503" }], 2).problem).toBe("Lending positions could not be read");
  });
});

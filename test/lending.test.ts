// Lending liquidation levels in the app: the aggregation into the published snapshot (lib/lending/levels.ts), the
// published file and its deep check (lib/data/lendingSchema.ts), and the de-identified decoder fixtures. The decoders
// themselves are the open core's (packages/core/test/lending.test.ts).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { emptyExposure, solLiquidation, type Exposure } from "@kroklabs/core/lending/exposure";
import { isPartlySol, isSolGroup, JLP_MINT, SOL_MINT } from "@kroklabs/core/lending/groups";
import * as K from "@kroklabs/core/lending/kamino";
import * as M from "@kroklabs/core/lending/marginfi";
import * as J from "@kroklabs/core/lending/jlend";
import { addExposure, chooseParts, classifyLendingError, combine, newTally, partFromTally, regrid, type Grid } from "../lib/lending/levels";
import { isLendingMap, LENDING_ERRORS, oldestPartAt, parseLendingMap, type LendingMap } from "../lib/data/lendingSchema";
import { JLEND_POSITION, JLEND_TICK, KAMINO_SLICE, MARGINFI_SLICE, scrubJlendPosition, scrubKaminoObligation, scrubMarginfiAccount } from "../lib/lending/fixtureScrub";
import { bucketTotals, liquidatedWithin } from "@kroklabs/core/map/queries";
import { niceStep } from "../lib/data/aggregate";
import { BASE58_ADDR, fixtureDir } from "./helpers";

const dir = fixtureDir("lending");
const load = (f: string) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
const bytes = (b64: string) => new Uint8Array(Buffer.from(b64, "base64"));
const rel = (a: number, b: number) => Math.abs(a / b - 1);
const ex = (p: Partial<Exposure>): Exposure => ({ ...emptyExposure(), ...p });

describe("Jupiter Lend partly-SOL legs in the aggregation (recorded positions)", () => {
  const fx = load("jlend.json");
  it("a JLP leg is counted in partlySol with its debt, never placed on the SOL axis (S3)", () => {
    const cases = (fx.cases as any[]).filter((c) => c.expected.kind === "partly-sol");
    expect(cases.length).toBeGreaterThan(0);
    for (const c of cases) {
      const v: J.JVault = { ...J.parseVaultConfig(bytes(c.vault.config)), ...J.parseVaultState(bytes(c.vault.state)), ...J.parseVaultMetadata(bytes(c.vault.metadata)) };
      const p = J.parsePosition(bytes(c.position));
      const t = c.tick ? J.parseTick(bytes(c.tick)) : undefined;
      const r = J.jlendExposure(p, v, t, (m) => c.prices[m]);
      if (!r.ok) throw new Error(`case not decoded: ${r.reason}`);
      const tally = newTally();
      expect(addExposure(tally, r.exposure, c.prices[SOL_MINT])).toBe("partly-sol");
      expect(tally.points).toHaveLength(0);
      expect(tally.partlySol).toEqual({ usd: r.exposure.debtUsd, n: 1 });
    }
  });
});

describe("lending aggregation (levels.ts)", () => {
  const ref = 100;
  const mk = (pts: [number, number, "c" | "d"][]) => {
    const t = newTally();
    for (const [debt, k, side] of pts) {
      // side c: SOL collateral vs stable debt, liquidation at ref * k; side d: stable collateral vs SOL debt
      t.scanned++;
      addExposure(t, side === "c" ? ex({ collSol: debt / k, debtOther: debt, debtUsd: debt, collateralUsd: debt / k / 0.8 }) : ex({ collOther: debt * k, debtSol: debt, debtUsd: debt, collateralUsd: debt * k }), ref);
    }
    return t;
  };
  const meta = { generatedAt: "2026-12-04T12:00:00.000Z", slot: 1, refPrice: ref, rpcCalls: 3 };

  it("tallies down / up / now / none / skip", () => {
    const t = newTally();
    expect(addExposure(t, ex({ collSol: 800, debtOther: 600, debtUsd: 600 }), ref)).toBe("down");
    expect(addExposure(t, ex({ collOther: 900, debtSol: 625, debtUsd: 500 }), ref)).toBe("up");
    expect(addExposure(t, ex({ collSol: 500, debtOther: 600, debtUsd: 600 }), ref)).toBe("now");
    expect(addExposure(t, ex({ collSol: 950, debtSol: 900, debtUsd: 720 }), ref)).toBe("none");
    expect(addExposure(t, ex({ collOther: 900, debtOther: 600, debtUsd: 600 }), ref)).toBe("skip"); // no SOL exposure
    expect(addExposure(t, ex({ collSol: 0.8, debtOther: 0.5, debtUsd: 0.5 }), ref)).toBe("skip"); // dust
    expect(t.points).toHaveLength(2);
    expect(t.now).toEqual({ usd: 600, n: 1 });
    expect(t.none).toEqual({ usd: 720, n: 1 });
  });

  it("combines protocols into one grid; buckets + overflow equal the totals; queries work on it", () => {
    const a = partFromTally(mk([[1000, 0.96, "c"], [500, 0.9, "c"], [300, 1.05, "d"]]), meta, ref);
    const b = partFromTally(mk([[2000, 0.92, "c"], [100, 0.3, "c"]]), meta, ref); // 0.3 -> overflow below
    const grid: Grid = a.grid;
    const m = combine({ kamino: a, marginfi: b, jlend: null }, grid, { generatedAt: meta.generatedAt, mark: ref, minDebtUsd: 1 });
    expect(isLendingMap(m)).toBe(true);
    expect(m.totals.long).toEqual({ usd: 3600, n: 4, collateralUsd: expect.any(Number) });
    const t = bucketTotals(m);
    expect(t.long).toEqual({ usd: 3600, n: 4 });
    expect(t.short).toEqual({ usd: 300, n: 1 });
    expect(liquidatedWithin(m, ref, 0.05).long).toEqual({ usd: 1000, n: 1 });
    expect(liquidatedWithin(m, ref, 0.1).long).toEqual({ usd: 3500, n: 3 });
    expect(liquidatedWithin(m, ref, 0.1).short).toEqual({ usd: 300, n: 1 });
    expect(oldestPartAt(m)).toBe(meta.generatedAt);
    expect(JSON.stringify(m)).not.toMatch(BASE58_ADDR);
  });

  it("a part kept from an earlier run is re-gridded without losing debt", () => {
    const old = partFromTally(mk([[1000, 0.96, "c"], [400, 1.04, "d"], [50, 0.2, "c"]]), { ...meta, generatedAt: "2026-12-04T09:00:00.000Z" }, 90);
    const ref2 = 130;
    const step = niceStep(ref2 * 0.0025);
    const start = Math.floor((ref2 * 0.5) / step) * step;
    const grid: Grid = { start, step, nBuckets: Math.round((Math.ceil((ref2 * 1.5) / step) * step - start) / step) };
    const m = combine({ kamino: old }, grid, { generatedAt: meta.generatedAt, mark: ref2, minDebtUsd: 1 });
    const t = bucketTotals(m);
    expect(t.long.usd).toBe(1050);
    expect(t.short.usd).toBe(400);
    expect(m.protocols.kamino!.generatedAt).toBe("2026-12-04T09:00:00.000Z");
    expect(oldestPartAt(m)).toBe("2026-12-04T09:00:00.000Z");
    const r = regrid(old.buckets, old.grid, grid);
    expect(r.buckets.reduce((s, b) => s + b[1], 0) + r.overflow.below.longUsd + r.overflow.above.longUsd).toBe(old.buckets.reduce((s, b) => s + b[1], 0));
  });
});

describe("published lending snapshot (public/data fallback)", () => {
  const f = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public", "data", "lending-SOL.json");
  it("exists, passes the deep check unchanged, has no addresses and stays small", () => {
    const raw = fs.readFileSync(f, "utf8");
    const m = JSON.parse(raw);
    expect(isLendingMap(m)).toBe(true);
    const p = parseLendingMap(m)!;
    expect(p).not.toBeNull();
    for (const k of ["kamino", "marginfi", "jlend"] as const) expect(p.protocols[k] === null).toBe(m.protocols[k] === null);
    expect(p.buckets).toEqual(m.buckets);
    expect(p.totals).toEqual(m.totals);
    expect(raw).not.toMatch(BASE58_ADDR);
    expect(raw.length).toBeLessThan(150_000);
    const t = bucketTotals(m);
    expect(t.long.n).toBe(m.totals.long.n);
    expect(t.short.n).toBe(m.totals.short.n);
    expect(Math.abs(t.long.usd - m.totals.long.usd)).toBeLessThanOrEqual(m.buckets.length * 3 + 10);
  });
});

// ---- B1: the decoder fixtures are de-identified -------------------------------------------------------------------
describe("fixtures hold no identifying borrower data", () => {
  const fx = { kamino: load("kamino.json"), marginfi: load("marginfi.json"), jlend: load("jlend.json") };
  const keys = (x: unknown, out = new Set<string>()): Set<string> => {
    if (Array.isArray(x)) x.forEach((v) => keys(v, out));
    else if (x && typeof x === "object") for (const [k, v] of Object.entries(x)) (out.add(k), keys(v, out));
    return out;
  };
  /** Bytes outside the allowed ranges must all be zero. */
  const onlyIn = (b: Uint8Array, allowed: [number, number][]) => {
    const ok = new Uint8Array(b.length);
    for (const [a, z] of allowed) ok.fill(1, a, z);
    return b.every((v, i) => v === 0 || ok[i] === 1);
  };
  it("no recording time, no absolute API values, no ids or owners in any fixture", () => {
    const forbidden = ["recordedAt", "userTotalDeposit", "userTotalBorrow", "loanToValue", "assetMaint", "liabMaint", "supply", "borrow", "dustBorrow", "nftId", "vaultId", "owner", "authority", "obligationAddress"];
    for (const [name, x] of Object.entries(fx)) for (const k of forbidden) expect(keys(x).has(k), `${name}: ${k}`).toBe(false);
  });
  it("protocol references are rounded ratios only", () => {
    const r3 = (v: number) => Math.abs(v * 1000 - Math.round(v * 1000)) < 1e-6;
    for (const c of fx.kamino.cases) if (c.kaminoApi) expect(Object.keys(c.kaminoApi).sort()).toEqual(["liquidationLtv", "ltv"]), expect(r3(c.kaminoApi.ltv) && r3(c.kaminoApi.liquidationLtv)).toBe(true);
    for (const c of fx.marginfi.cases) if (c.program) expect(Object.keys(c.program)).toEqual(["assetToLiab"]), expect(r3(c.program.assetToLiab)).toBe(true);
    for (const c of fx.jlend.cases)
      if (c.jupiterApi) for (const v of Object.values(c.jupiterApi) as number[]) expect(Number(v.toPrecision(4))).toBe(v);
    expect(fx.kamino.cases.some((c: any) => c.kaminoApi) && fx.jlend.cases.some((c: any) => c.jupiterApi)).toBe(true);
  });
  it("Kamino obligation slices carry only the decoder's fields (no market values, timestamps or tiers)", () => {
    const allowed: [number, number][] = [[KAMINO_SLICE.elevationGroup, KAMINO_SLICE.elevationGroup + 1]];
    for (let k = 0; k < KAMINO_SLICE.deposit.n; k++) allowed.push([KAMINO_SLICE.deposit.at + k * KAMINO_SLICE.deposit.size, KAMINO_SLICE.deposit.at + k * KAMINO_SLICE.deposit.size + 40]);
    for (let k = 0; k < KAMINO_SLICE.borrow.n; k++) {
      const o = KAMINO_SLICE.borrow.at + k * KAMINO_SLICE.borrow.size;
      allowed.push([o, o + 64], [o + 88, o + 104]);
    }
    for (const c of fx.kamino.cases) {
      const b = bytes(c.obligation);
      expect(b.length).toBe(KAMINO_SLICE.length);
      expect(onlyIn(b, allowed)).toBe(true);
    }
  });
  it("marginfi balance slots carry only active flag, bank and the two share amounts", () => {
    for (const c of fx.marginfi.cases) {
      const b = bytes(c.account);
      expect(b.length).toBe(MARGINFI_SLICE.length);
      const allowed: [number, number][] = [];
      for (let k = 0; k < MARGINFI_SLICE.n; k++) allowed.push([k * 104, k * 104 + 33], [k * 104 + 40, k * 104 + 72]);
      expect(onlyIn(b, allowed)).toBe(true);
    }
  });
  it("Jupiter Lend positions and ticks: vaultId, nftId, position mint and the tick's total debt are zero", () => {
    for (const c of fx.jlend.cases) {
      const p = bytes(c.position);
      expect(p.length).toBe(JLEND_POSITION.length);
      expect(p.subarray(0, JLEND_POSITION.mint + 32).every((x) => x === 0)).toBe(true);
      expect(J.parsePosition(p)).toMatchObject({ vaultId: 0, nftId: 0 });
      if (c.tick) {
        const t = bytes(c.tick);
        expect(t.length).toBe(JLEND_TICK.length);
        expect(J.parseTick(t).vaultId).toBe(0);
        expect(t.subarray(JLEND_TICK.rawDebt).every((x) => x === 0)).toBe(true);
      }
    }
  });
  it("fixture borrowers are mid-ranked, not whales", () => {
    const debts = [...fx.kamino.cases, ...fx.marginfi.cases, ...fx.jlend.cases].map((c: any) => c.expected.debtUsd as number);
    expect(Math.max(...debts)).toBeLessThan(100_000);
  });
  it("scrubbing scales balances only: liquidation prices are unchanged, debt scales by the factor", () => {
    const S = { num: 371_113n, den: 1_000_000n };
    const reserveRaw = new Map(Object.entries(fx.kamino.reserves as Record<string, string>).map(([k, v]) => [k, bytes(v)]));
    const reserves = new Map([...reserveRaw].map(([k, v]) => [k, K.parseReserve(k, v)]));
    const groups = K.parseElevationGroups(bytes(fx.kamino.market));
    const sol = reserves.get(fx.kamino.solReserve)!;
    for (const c of fx.kamino.cases) {
      const a = K.kaminoExposure(K.parseObligation(bytes(c.obligation)), reserves, groups, sol.price);
      const b = K.kaminoExposure(K.parseObligation(scrubKaminoObligation(bytes(c.obligation), (k) => reserveRaw.get(k), S)), reserves, groups, sol.price);
      if (!a.ok || !b.ok) throw new Error("decode");
      // raw amounts are integers, so rounding one base unit of a small leg is the only difference
      expect(rel(b.exposure.debtUsd, a.exposure.debtUsd * 0.371113)).toBeLessThan(1e-6);
      const la = solLiquidation(a.exposure, sol.price), lb = solLiquidation(b.exposure, sol.price);
      expect(lb.kind).toBe(la.kind);
      if ("liq" in la && "liq" in lb) expect(rel(lb.liq, la.liq)).toBeLessThan(1e-6);
    }
    const banks = new Map<string, M.MBank>(Object.entries(fx.marginfi.banks as Record<string, string>).map(([k, v]) => [k, M.parseBank(k, bytes(v))]));
    const oracles = new Map<string, Uint8Array>(Object.entries(fx.marginfi.oracles as Record<string, string>).map(([k, v]) => [k, bytes(v)]));
    const prices = new Map([...banks.values()].map((b) => [b.address, M.bankPrice(b, (k) => oracles.get(k), () => null)]));
    for (const c of fx.marginfi.cases) {
      const a = M.marginfiExposure(M.parseAccount(bytes(c.account)), banks, prices);
      const b = M.marginfiExposure(M.parseAccount(scrubMarginfiAccount(bytes(c.account), S)), banks, prices);
      if (!a.ok || !b.ok) throw new Error("decode");
      expect(rel(b.exposure.debtSol + b.exposure.debtOther, (a.exposure.debtSol + a.exposure.debtOther) * 0.371113)).toBeLessThan(1e-6);
    }
    for (const c of fx.jlend.cases) {
      const v: J.JVault = { ...J.parseVaultConfig(bytes(c.vault.config)), ...J.parseVaultState(bytes(c.vault.state)), ...J.parseVaultMetadata(bytes(c.vault.metadata)) };
      const a = J.jlendExposure(J.parsePosition(bytes(c.position)), v, undefined, (m) => c.prices[m]);
      const b = J.jlendExposure(J.parsePosition(scrubJlendPosition(bytes(c.position), S)), v, undefined, (m) => c.prices[m]);
      if (!a.ok || !b.ok) throw new Error("decode");
      expect(rel(b.exposure.debtUsd, a.exposure.debtUsd * 0.371113)).toBeLessThan(1e-6);
      const la = solLiquidation(a.exposure, c.prices[SOL_MINT]), lb = solLiquidation(b.exposure, c.prices[SOL_MINT]);
      if ("liq" in la && "liq" in lb) expect(rel(lb.liq, la.liq)).toBeLessThan(1e-6);
    }
  });
});

describe("JLP in the aggregation", () => {
  it("aggregation: counted in partlySol with its debt, absent from the buckets and totals", () => {
    const t = newTally();
    expect(addExposure(t, ex({ collOther: 900, debtSol: 625, debtUsd: 7_500_000, partlySolLeg: true }), 100)).toBe("partly-sol");
    expect(addExposure(t, ex({ collOther: 900, debtOther: 600, debtUsd: 600, partlySolLeg: true }), 100)).toBe("partly-sol"); // JLP/USDC
    expect(addExposure(t, ex({ debtSol: 1, debtUsd: 0.5, partlySolLeg: true }), 100)).toBe("skip"); // dust stays dust
    const part = partFromTally(t, { generatedAt: "2026-12-04T12:00:00.000Z", slot: 1, refPrice: 100, rpcCalls: 1 }, 100);
    expect(part.partlySol).toEqual({ usd: 7_500_600, n: 2 });
    expect(part.buckets).toEqual([]);
    expect(part.totals.short.usd + part.totals.long.usd).toBe(0);
  });
});

// ---- S4: deep validation of the lending file -----------------------------------------------------------------------
describe("lending file deep check (parseLendingMap)", () => {
  const ref = 100;
  const meta = { generatedAt: "2026-12-04T12:00:00.000Z", slot: 1, refPrice: ref, rpcCalls: 3 };
  const tally = (pts: [number, number][]) => {
    const t = newTally();
    for (const [debt, k] of pts) addExposure(t, ex({ collSol: debt / k, debtOther: debt, debtUsd: debt, collateralUsd: debt / k / 0.8 }), ref);
    return t;
  };
  const file = (): LendingMap => {
    const a = partFromTally(tally([[1000, 0.96], [500, 0.9]]), meta, ref);
    const b = partFromTally(tally([[2000, 0.92]]), meta, ref);
    const c = partFromTally(tally([[300, 0.97]]), meta, ref);
    return JSON.parse(JSON.stringify(combine({ kamino: a, marginfi: b, jlend: c }, a.grid, { generatedAt: meta.generatedAt, mark: ref, minDebtUsd: 1 })));
  };
  it("a sound file passes unchanged", () => {
    const f = file();
    const p = parseLendingMap(f)!;
    expect(p.buckets).toEqual(f.buckets);
    expect(p.totals).toEqual(f.totals);
    expect(p.overflow).toEqual(f.overflow);
  });
  it("a part with a bad bucket, total or grid is dropped and the combined numbers are rebuilt without it", () => {
    const bads: ((x: any) => void)[] = [
      (x) => (x.protocols.kamino.buckets[0][1] = "1000"),
      (x) => (x.protocols.kamino.buckets[0][2] = null), // a NaN written by JSON.stringify
      (x) => x.protocols.kamino.buckets[0].pop(),
      (x) => (x.protocols.kamino.buckets[0][1] = -5),
      (x) => (x.protocols.kamino.buckets[0][0] = x.nBuckets + 3),
      (x) => (x.protocols.kamino.buckets[0][0] = 1.5),
      (x) => (x.protocols.kamino.buckets = "nope"),
      (x) => (x.protocols.kamino.totals.long.usd = "big"),
      (x) => delete x.protocols.kamino.totals.short,
      (x) => (x.protocols.kamino.grid.step = 99),
      (x) => (x.protocols.kamino.generatedAt = "yesterday"),
      (x) => (x.protocols.kamino.noSolTrigger = null),
      (x) => (x.protocols.kamino.partlySol = { usd: -1, n: 0 }),
      (x) => (x.protocols.kamino.overflow.below.longN = 0.5),
    ];
    for (const mutate of bads) {
      const f = file();
      mutate(f);
      const p = parseLendingMap(f)!;
      expect(p, mutate.toString()).not.toBeNull();
      expect(p.protocols.kamino).toBeNull();
      expect(p.protocols.marginfi).not.toBeNull();
      expect(p.totals.long).toEqual({ usd: 2300, n: 2, collateralUsd: expect.any(Number) });
      const t = bucketTotals(p);
      expect(t.long).toEqual({ usd: 2300, n: 2 });
    }
  });
  it("partial files (protocols null or missing) are fine; the top-level numbers come from the parts", () => {
    const f: any = file();
    f.protocols.marginfi = null;
    delete f.protocols.jlend;
    f.buckets = [[0, "x"]]; // never trusted: rebuilt from the parts
    const p = parseLendingMap(f)!;
    expect(p.protocols.marginfi).toBeNull();
    expect(p.protocols.jlend).toBeNull();
    expect(bucketTotals(p).long).toEqual({ usd: 1500, n: 2 });
  });
  it("an unusable top level or no usable part: null", () => {
    const cases: ((x: any) => void)[] = [
      (x) => (x.schema = 2),
      (x) => (x.kind = "perps"),
      (x) => (x.step = 0),
      (x) => (x.mark = "100"),
      (x) => (x.generatedAt = "soon"),
      (x) => (x.nBuckets = 1.5),
      (x) => (x.protocols = null),
      (x) => (x.protocols = { kamino: { bad: true }, marginfi: 7, jlend: null }),
    ];
    for (const mutate of cases) {
      const f = file();
      mutate(f);
      expect(parseLendingMap(f), mutate.toString()).toBeNull();
    }
    for (const x of [null, undefined, 42, "x", [], {}]) expect(parseLendingMap(x)).toBeNull();
  });
  it("error codes: the published set only; legacy free text becomes 'other'", () => {
    const f: any = file();
    f.protocols.kamino.error = "public endpoint refused getProgramAccounts (HTTP 403 at https://example/?api-key=x)";
    f.protocols.marginfi.error = "http_429";
    const p = parseLendingMap(f)!;
    expect(p.protocols.kamino!.error).toBe("other");
    expect(p.protocols.marginfi!.error).toBe("http_429");
    expect(JSON.stringify(p)).not.toContain("api-key");
  });
  it("collector part choice: invalid previous parts are never carried forward; invalid fresh parts never published", () => {
    const prev: any = file();
    prev.protocols.kamino.buckets[0][1] = null; // bad
    const now = Date.parse(meta.generatedAt) + 3 * 3_600_000;
    const r = chooseParts({}, prev, { kamino: "timeout", marginfi: "refused" }, now, 24 * 3_600_000);
    expect(r.parts.kamino).toBeNull();
    expect(r.parts.marginfi).toMatchObject({ error: "refused", generatedAt: meta.generatedAt });
    expect(r.parts.jlend).toMatchObject({ generatedAt: meta.generatedAt });
    // a fresh part with a non-finite value falls back to the previous valid part
    const fresh = partFromTally(tally([[700, 0.95]]), { ...meta, generatedAt: new Date(now).toISOString() }, ref);
    fresh.buckets[0][1] = NaN;
    const r2 = chooseParts({ marginfi: fresh }, prev, {}, now, 24 * 3_600_000);
    expect(r2.rejectedFresh).toEqual(["marginfi"]);
    expect(r2.parts.marginfi).toMatchObject({ error: "other", generatedAt: meta.generatedAt });
    // too old to keep
    expect(chooseParts({}, file(), {}, now + 30 * 3_600_000, 24 * 3_600_000).parts).toEqual({ kamino: null, marginfi: null, jlend: null });
  });
  it("collector errors are published as a fixed code, never the message", () => {
    const timeout = Object.assign(new Error("signal timed out"), { name: "TimeoutError" });
    expect(classifyLendingError(timeout)).toBe("timeout");
    expect(classifyLendingError(Object.assign(new Error("getProgramAccounts: HTTP 429"), { status: 429 }))).toBe("http_429");
    expect(classifyLendingError(Object.assign(new Error("getProgramAccounts: scan aborted"), { status: 200, code: -32010 }))).toBe("refused");
    expect(classifyLendingError(Object.assign(new Error("getProgramAccounts: HTTP 503"), { status: 503 }))).toBe("refused");
    expect(classifyLendingError(new Error("Kamino: SOL reserve price is 4000 s old (stale)"))).toBe("other");
    expect(classifyLendingError("weird")).toBe("other");
    for (const e of [timeout, new Error("x"), null]) expect(LENDING_ERRORS).toContain(classifyLendingError(e));
  });
});

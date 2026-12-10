// Lending liquidation levels: the SOL-move math and each protocol's decoder on recorded mainnet bytes (checked against
// the protocol's own numbers recorded at the same moment).
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { emptyExposure, solLiquidation, type Exposure } from "../src/lending/exposure.ts";
import { isPartlySol, isSolGroup, JLP_MINT, SOL_MINT } from "../src/lending/groups.ts";
import * as K from "../src/lending/kamino.ts";
import * as M from "../src/lending/marginfi.ts";
import * as J from "../src/lending/jlend.ts";
import { fixtureDir } from "./helpers.ts";

const dir = fixtureDir("lending");
const load = (f: string) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
const bytes = (b64: string) => new Uint8Array(Buffer.from(b64, "base64"));
const rel = (a: number, b: number) => Math.abs(a / b - 1);
const ex = (p: Partial<Exposure>): Exposure => ({ ...emptyExposure(), ...p });

describe("SOL-move liquidation price (exposure.ts)", () => {
  it("SOL collateral against stable debt liquidates when SOL falls to debt / weighted collateral", () => {
    // 10 SOL at $100, LT 0.8 -> weighted 800; debt 600 USDC -> k = 0.75 -> $75
    const r = solLiquidation(ex({ collSol: 800, debtOther: 600, debtUsd: 600, collateralUsd: 1000 }), 100);
    expect(r.kind).toBe("down");
    expect(r.kind === "down" && r.liq).toBeCloseTo(75, 10);
  });
  it("stable collateral against SOL debt liquidates when SOL rises", () => {
    // 1000 USDC x 0.9 = 900 weighted; 5 SOL debt at $100 x bf 1.25 = 625 -> k = 1.44 -> $144
    const r = solLiquidation(ex({ collOther: 900, debtSol: 625, debtUsd: 500, collateralUsd: 1000 }), 100);
    expect(r.kind).toBe("up");
    expect(r.kind === "up" && r.liq).toBeCloseTo(144, 10);
  });
  it("mixed legs: root of (collSol - debtSol) k + (collOther - debtOther) = 0", () => {
    const e = ex({ collSol: 800, collOther: 100, debtSol: 200, debtOther: 500, debtUsd: 700, collateralUsd: 1100 });
    const r = solLiquidation(e, 50);
    expect(r.kind).toBe("down");
    if (r.kind === "down") {
      const k = r.liq / 50;
      expect((e.collSol - e.debtSol) * k + (e.collOther - e.debtOther)).toBeCloseTo(0, 9);
    }
  });
  it("already past the threshold -> now; hedged or covered -> none; no debt -> none", () => {
    expect(solLiquidation(ex({ collSol: 500, debtOther: 600, debtUsd: 600 }), 100).kind).toBe("now");
    expect(solLiquidation(ex({ collSol: 950, debtSol: 900, debtUsd: 720 }), 100).kind).toBe("none"); // LST/SOL loop
    expect(solLiquidation(ex({ collSol: 500, collOther: 900, debtOther: 600, debtUsd: 600 }), 100).kind).toBe("none"); // stables cover
    expect(solLiquidation(ex({ collSol: 500 }), 100).kind).toBe("none");
  });
  it("SOL group: SOL and LSTs move together, stables and BTC do not", () => {
    expect(isSolGroup(SOL_MINT)).toBe(true);
    expect(isSolGroup("J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn")).toBe(true);
    expect(isSolGroup("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v")).toBe(false);
    expect(isSolGroup("cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij")).toBe(false);
  });
});

describe("Kamino main market (recorded obligations vs Kamino's API ratios)", () => {
  const fx = load("kamino.json");
  const reserves = new Map<string, K.KReserve>(Object.entries(fx.reserves as Record<string, string>).map(([k, v]) => [k, K.parseReserve(k, bytes(v))]));
  const groups = K.parseElevationGroups(bytes(fx.market));
  const sol = reserves.get(fx.solReserve)!;
  it("decodes reserves and elevation groups", () => {
    expect(sol.mint).toBe(SOL_MINT);
    expect(sol.decimals).toBe(9);
    expect(sol.price).toBeGreaterThan(1);
    expect(sol.liqThreshold).toBeGreaterThan(0.5);
    expect(groups.size).toBeGreaterThan(0);
  });
  for (const [i, c] of (fx.cases as any[]).entries()) {
    it(`obligation ${i + 1} (${c.expected.kind}): same liquidation price as recorded; LTV / liquidation LTV match the API`, () => {
      const ob = K.parseObligation(bytes(c.obligation));
      expect(bytes(c.obligation).length).toBe(K.OBLIGATION_SLICE.length);
      const r = K.kaminoExposure(ob, reserves, groups, sol.price);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const l = solLiquidation(r.exposure, sol.price);
      expect(l.kind).toBe(c.expected.kind);
      if (c.expected.liq !== null && (l.kind === "down" || l.kind === "up")) expect(rel(l.liq, c.expected.liq)).toBeLessThan(1e-9);
      expect(rel(r.exposure.debtUsd, c.expected.debtUsd)).toBeLessThan(1e-9);
      const h = K.kaminoHealth(r.exposure);
      if (c.kaminoApi) {
        // the API values are stored rounded to 3 decimals (fixtures keep ratios only)
        expect(Math.abs(h.ltv - c.kaminoApi.ltv)).toBeLessThan(0.002);
        expect(Math.abs(h.liquidationLtv - c.kaminoApi.liquidationLtv)).toBeLessThan(0.002);
      }
    });
  }
});

describe("marginfi main group (recorded accounts vs the program's own pulse_health A/L)", () => {
  const fx = load("marginfi.json");
  const banks = new Map<string, M.MBank>(Object.entries(fx.banks as Record<string, string>).map(([k, v]) => [k, M.parseBank(k, bytes(v))]));
  const oracles = new Map<string, Uint8Array>(Object.entries(fx.oracles as Record<string, string>).map(([k, v]) => [k, bytes(v)]));
  const prices = new Map([...banks.values()].map((b) => [b.address, M.bankPrice(b, (k) => oracles.get(k), () => null)]));
  const ref = prices.get(fx.solBank)!.price;
  it("prices every recorded bank from its own oracle setup", () => {
    for (const [k, p] of prices) expect(p, banks.get(k)!.setup).not.toBeNull();
    expect(ref).toBeGreaterThan(1);
  });
  for (const [i, c] of (fx.cases as any[]).entries()) {
    it(`account ${i + 1} (${c.expected.kind}${c.emode ? ", e-mode" : ""}): A / L matches the program within 0.2 %`, () => {
      const acct = M.parseAccount(bytes(c.account));
      const r = M.marginfiExposure(acct, banks, prices);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const A = r.exposure.collSol + r.exposure.collOther;
      const L = r.exposure.debtSol + r.exposure.debtOther;
      expect(rel(A, c.expected.A)).toBeLessThan(1e-9);
      expect(rel(L, c.expected.L)).toBeLessThan(1e-9);
      const l = solLiquidation(r.exposure, ref);
      expect(l.kind).toBe(c.expected.kind);
      if (c.expected.liq !== null && (l.kind === "down" || l.kind === "up")) expect(rel(l.liq, c.expected.liq)).toBeLessThan(1e-9);
      if (c.program) expect(rel(A / L, c.program.assetToLiab)).toBeLessThan(0.002); // stored rounded to 3 decimals
    });
  }
  it("e-mode: an entry offered by every liability bank raises the collateral weight, a missing one does not", () => {
    const bank = (address: string, o: Partial<M.MBank>): M.MBank => ({
      address, mint: address, decimals: 9, assetShareValue: 1, liabShareValue: 1, assetWeightMaint: 0.8, liabWeightMaint: 1.2, setup: "Fixed",
      oracleKeys: [], riskTier: 0, scopeIndex: 0, maxConf: 0, fixedPrice: 1, emodeTag: 0, emodeOn: false, emodeEntries: [], ...o,
    });
    const bs = new Map([
      ["lst", bank("lst", { emodeTag: 7 })],
      ["sol", bank("sol", { emodeOn: true, emodeEntries: [{ tag: 7, maint: 0.95 }] })],
      ["usdc", bank("usdc", { emodeOn: true, emodeEntries: [{ tag: 9, maint: 0.99 }] })],
    ]);
    const a = (liab: string[]): M.MAccount => ({ balances: [{ bank: "lst", assetShares: 1e9, liabShares: 0 }, ...liab.map((b) => ({ bank: b, assetShares: 0, liabShares: 1e8 }))] });
    expect(M.emodeMaintWeights(a(["sol"]), bs).get(7)).toBe(0.95);
    expect(M.emodeMaintWeights(a(["sol", "usdc"]), bs).size).toBe(0);
  });
});

describe("Jupiter Lend (recorded positions vs Jupiter's API ratios)", () => {
  const fx = load("jlend.json");
  it("tick math: ratio(0) = 2^48, ratio(t) = 1.0015^t", () => {
    expect(J.ratioAtTick(0)).toBe(2n ** 48n);
    for (const t of [1, 100, 2534, -2534, 16000]) expect(rel(Number(J.ratioAtTick(t)) / 2 ** 48, 1.0015 ** t)).toBeLessThan(1e-8);
    expect(() => J.ratioAtTick(16384)).toThrow();
  });
  for (const [i, c] of (fx.cases as any[]).entries()) {
    it(`position ${i + 1} (${c.expected.kind}): debt per collateral and liquidation price match the API amounts`, () => {
      const v: J.JVault = { ...J.parseVaultConfig(bytes(c.vault.config)), ...J.parseVaultState(bytes(c.vault.state)), ...J.parseVaultMetadata(bytes(c.vault.metadata)) };
      const p = J.parsePosition(bytes(c.position));
      const t = c.tick ? J.parseTick(bytes(c.tick)) : undefined;
      const r = J.jlendExposure(p, v, t, (m) => c.prices[m]);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(rel(r.exposure.debtUsd, c.expected.debtUsd)).toBeLessThan(1e-9);
      if (c.expected.kind === "partly-sol") {
        // a JLP leg: priced, but never placed on the SOL axis (S3)
        expect(r.exposure.partlySolLeg).toBe(true);
        expect(isPartlySol(v.supplyToken) || isPartlySol(v.borrowToken)).toBe(true);
      } else {
        const l = solLiquidation(r.exposure, c.prices[SOL_MINT]);
        expect(l.kind).toBe(c.expected.kind);
        if (c.expected.liq !== null && (l.kind === "down" || l.kind === "up")) expect(rel(l.liq, c.expected.liq)).toBeLessThan(1e-9);
      }
      if (c.jupiterApi) {
        // debt per collateral in tokens: ours from the decoded amounts, the API's from its own amounts (4 significant digits)
        const ourRatio = r.exposure.debtUsd / c.prices[v.borrowToken] / (r.exposure.collateralUsd / c.prices[v.supplyToken]);
        expect(rel(ourRatio, c.jupiterApi.borrowPerSupply)).toBeLessThan(0.003);
        // liquidation collateral price (debt per collateral): ours from the tick, the API's from borrow + dust over supply
        const rpt = (d: number) => (d < 9 ? 1e9 : 10 ** d);
        const ours = (Number(J.ratioAtTick(p.tick)) / 2 ** 48) * (v.vaultBorrowExchangePrice / v.vaultSupplyExchangePrice) * (rpt(v.supplyDecimals) / rpt(v.borrowDecimals)) / v.liquidationThreshold;
        expect(rel(ours, c.jupiterApi.tickDebtPerSupply / v.liquidationThreshold)).toBeLessThan(0.003);
      }
    });
  }
  it("liquidated ticks and supply-only positions are not drawn", () => {
    const c = fx.cases[0];
    const v: J.JVault = { ...J.parseVaultConfig(bytes(c.vault.config)), ...J.parseVaultState(bytes(c.vault.state)), ...J.parseVaultMetadata(bytes(c.vault.metadata)) };
    const p = J.parsePosition(bytes(c.position));
    expect(J.jlendExposure(p, v, { vaultId: p.vaultId, tick: p.tick, isLiquidated: true, totalIds: p.tickId }, (m) => c.prices[m])).toEqual({ ok: false, reason: "liquidated-tick" });
    expect(J.jlendExposure({ ...p, supplyOnly: true }, v, undefined, (m) => c.prices[m])).toEqual({ ok: false, reason: "supply-only" });
  });
});

describe("JLP (price only partly follows SOL)", () => {
  const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  it("is neither in the SOL group nor held as a plain asset", () => {
    expect(isPartlySol(JLP_MINT)).toBe(true);
    expect(isSolGroup(JLP_MINT)).toBe(false);
    expect(isPartlySol(SOL_MINT) || isPartlySol(USDC)).toBe(false);
  });
  const jv = (supplyToken: string, borrowToken: string): J.JVault => ({
    vaultId: 0, liquidationThreshold: 0.85, vaultType: 0, supplyToken, borrowToken, supplyDecimals: 6, borrowDecimals: 9,
    vaultSupplyExchangePrice: 1e12, vaultBorrowExchangePrice: 1e12, topmostTick: 0,
  });
  const pos: J.JPosition = { vaultId: 0, nftId: 0, supplyOnly: false, tick: -200, tickId: 0, supplyRaw: 1_000_000_000_000n, dustDebtRaw: 0n };
  const price = (m: string) => ({ [JLP_MINT]: 4, [SOL_MINT]: 100, [USDC]: 1 })[m];
  it("Jupiter Lend: JLP/SOL (was drawn as 'SOL rises') and JLP/USDC (was dropped as not-SOL) are both flagged", () => {
    for (const v of [jv(JLP_MINT, SOL_MINT), jv(JLP_MINT, USDC), jv(SOL_MINT, JLP_MINT)]) {
      const r = J.jlendExposure(pos, v, undefined, price);
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.exposure.partlySolLeg).toBe(true);
    }
    const plain = J.jlendExposure(pos, jv(SOL_MINT, USDC), undefined, price);
    expect(plain.ok && plain.exposure.partlySolLeg).toBeFalsy();
  });
  it("Kamino: any JLP deposit or borrow flags the obligation", () => {
    const res = (address: string, mint: string, p: number): K.KReserve => ({
      address, market: "m", mint, decimals: 6, price: p, priceTs: 0, available: 1e12, borrowed: 0, fees: 0, cumBorrowRate: 1, ctokenSupply: 1e12,
      ltv: 0.7, liqThreshold: 0.8, borrowFactor: 1, status: 0, name: "",
    });
    const reserves = new Map([["jlp", res("jlp", JLP_MINT, 4)], ["sol", res("sol", SOL_MINT, 100)], ["usdc", res("usdc", USDC, 1)]]);
    const ob = (dep: string, bor: string): K.KObligation => ({ deposits: [{ reserve: dep, ctokens: 1e9 }], borrows: [{ reserve: bor, borrowedSf: 1e6, cumRate: 1 }], elevationGroup: 0 });
    const a = K.kaminoExposure(ob("jlp", "sol"), reserves, new Map(), 100);
    const b = K.kaminoExposure(ob("sol", "usdc"), reserves, new Map(), 100);
    expect(a.ok && a.exposure.partlySolLeg).toBe(true);
    expect(b.ok && b.exposure.partlySolLeg).toBeFalsy();
  });
  it("marginfi: a JLP bank flags the account", () => {
    const bank = (address: string, mint: string, fixedPrice: number): M.MBank => ({
      address, mint, decimals: 6, assetShareValue: 1, liabShareValue: 1, assetWeightMaint: 0.8, liabWeightMaint: 1.1, setup: "Fixed",
      oracleKeys: [], riskTier: 0, scopeIndex: 0, maxConf: 0, fixedPrice, emodeTag: 0, emodeOn: false, emodeEntries: [],
    });
    const banks = new Map([["jlp", bank("jlp", JLP_MINT, 4)], ["sol", bank("sol", SOL_MINT, 100)]]);
    const prices = new Map([["jlp", { price: 4, conf: 0 }], ["sol", { price: 100, conf: 0 }]]);
    const r = M.marginfiExposure({ balances: [{ bank: "jlp", assetShares: 1e9, liabShares: 0 }, { bank: "sol", assetShares: 0, liabShares: 1e6 }] }, banks, prices);
    expect(r.ok && r.exposure.partlySolLeg).toBe(true);
  });
});

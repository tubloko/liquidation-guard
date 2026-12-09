// What a liquidation would cost (lib/risk-core/liqCost.ts): the pure rules with hand-computed numbers, the decoders of
// the parameters on recorded protocol bytes, and the rules against recorded real liquidations (test/fixtures/liq-cost,
// numbers only; docs/liq-cost.md).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import {
  gmtradeLiqCost, jupiterLiqCost, kaminoLiqCost, liqCostHow, liqCostText, marginfiPremium, phoenixLiqCost, restoreLiqCost, type KaminoLiqParams,
} from "../lib/risk-core/liqCost";
import * as K from "../lib/lending/kamino";
import * as M from "../lib/lending/marginfi";
import * as J from "../lib/lending/jlend";
import { decodeMarket } from "../lib/gmtrade/layout";
import { decodeCustody } from "../lib/jupiter/layout";
import { b64ToBytes } from "../lib/jupiter/bytes";
import { CUSTODIES } from "../lib/jupiter/constants";
import { fixtureData, jupiterFixtures } from "./helpers";
import { buildJupiterWallet } from "../lib/jupiter/positions";
import { unifyJupiter } from "../lib/risk-core/unify";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
const load = (f: string) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
const bytes = (b64: string) => new Uint8Array(Buffer.from(b64, "base64"));
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

const MAIN: Omit<KaminoLiqParams, "collBonusBps" | "debtBonusBps"> = { closeFactor: 0.1, insolvencyLtv: 0.95, minFullUsd: 2, maxAtOnceUsd: 2_500_000, emodeMaxBonusBps: null };

describe("liquidation cost rules (hand-computed)", () => {
  it("Jupiter Perps: whole position, the margin left (size / max leverage) is the penalty", () => {
    const c = jupiterLiqCost({ sizeUsd: 10_000, maxLossUsd: 20 + 6 + 1.5, closeFeeUsd: 6, borrowFeeUsd: 1.5 });
    expect(c).toMatchObject({ venue: "jupiter", liquidatedValueUsd: 10_000, partial: false, totalUsd: 10_000 });
    expect(c.penaltyUsd).toBeCloseTo(20, 9);
    expect(c.penaltyRate).toBeCloseTo(0.002, 12);
    expect(liqCostText(c)).toBe("≈ $20 penalty · whole $10k position closed");
  });

  it("GMTrade: whole position, size x the market's liquidation fee factor", () => {
    const c = gmtradeLiqCost({ sizeUsd: 12_400, liquidationFeeFactor: 0.0005 });
    expect(c.penaltyUsd).toBeCloseTo(6.2, 9);
    expect(c.partial).toBe(false);
    expect(liqCostText(c)).toBe("≈ $6.20 fee · whole $12k position closed");
    expect(gmtradeLiqCost({ sizeUsd: 100, liquidationFeeFactor: null }).penaltyUsd).toBeNull();
  });

  it("Phoenix: not available", () => {
    expect(phoenixLiqCost()).toMatchObject({ penaltyUsd: null, liquidatedValueUsd: null });
    expect(liqCostText(phoenixLiqCost())).toBe("Not available");
  });

  it("Kamino SOL / USDC at its SOL liquidation price: 10% of the debt, 1% bonus", () => {
    // SOL collateral $10,000 now, USDC debt $8,000, liquidated if SOL falls 10% (k = 0.9).
    const c = kaminoLiqCost(
      { collateral: [{ usd: 10_000, sol: true }], debt: [{ usd: 8_000, sol: false }], liqLtv: 8_000 / 9_000, debtUsd: 8_000, bfDebtUsd: 8_000, k: 0.9 },
      { ...MAIN, collBonusBps: [100], debtBonusBps: [100] },
    );
    expect(c.liquidatedValueUsd).toBeCloseTo(800, 9);
    expect(c.penaltyUsd).toBeCloseTo(8, 9);
    expect(c).toMatchObject({ partial: true, upTo: false, totalUsd: 8_000, penaltyRate: 0.01 });
    expect(liqCostText(c)).toBe("≈ $8.00 penalty · $800 of $8.0k debt repaid");
    expect(liqCostHow(c)).toMatch(/^Estimate at the liquidation price\. 1\.0% of what is repaid\. Each liquidation repays up to 10%/);
  });

  it("Kamino: the worst reserve pair's minimum bonus (ETH 5%), capped by an elevation group's max bonus", () => {
    const legs = { collateral: [{ usd: 5_000, sol: false }, { usd: 5_000, sol: true }], debt: [{ usd: 6_000, sol: false }], liqLtv: 0.8, debtUsd: 6_000, bfDebtUsd: 6_000, k: 1 };
    const c = kaminoLiqCost(legs, { ...MAIN, collBonusBps: [500, 100], debtBonusBps: [100] });
    expect(c.penaltyRate).toBeCloseTo(0.05, 12);
    expect(c.upTo).toBe(true);
    expect(c.liquidatedValueUsd).toBeCloseTo(600, 9);
    const e = kaminoLiqCost(legs, { ...MAIN, collBonusBps: [500, 100], debtBonusBps: [100], emodeMaxBonusBps: 300 });
    expect(e.penaltyRate).toBeCloseTo(0.03, 12);
  });

  it("Kamino: above the insolvency LTV one liquidation may repay all; a borrow under $2 is repaid in full", () => {
    const hi = kaminoLiqCost(
      { collateral: [{ usd: 10_000, sol: true }], debt: [{ usd: 9_500, sol: true }], liqLtv: 0.95, debtUsd: 9_500, bfDebtUsd: 9_500, k: 1 },
      { ...MAIN, collBonusBps: [100], debtBonusBps: [100], emodeMaxBonusBps: 300 },
    );
    expect(hi.partial).toBe(false);
    expect(hi.liquidatedValueUsd).toBeCloseTo(9_500, 6);
    expect(liqCostText(hi)).toBe("≈ $95 penalty · all $9.5k of debt repaid");
    const tiny = kaminoLiqCost({ collateral: [{ usd: 10, sol: true }], debt: [{ usd: 1.5, sol: false }], liqLtv: 0.8, debtUsd: 1.5, bfDebtUsd: 1.5, k: 1 }, { ...MAIN, collBonusBps: [100], debtBonusBps: [100] });
    expect(tiny).toMatchObject({ partial: false, liquidatedValueUsd: 1.5 });
  });

  it("Kamino: capped by the largest borrow, the max at once and the collateral cover", () => {
    const c = kaminoLiqCost(
      { collateral: [{ usd: 3e7, sol: true }], debt: [{ usd: 2.6e7, sol: false }, { usd: 100, sol: false }], liqLtv: 0.87, debtUsd: 2.6e7, bfDebtUsd: 2.6e7, k: 1 },
      { ...MAIN, collBonusBps: [100], debtBonusBps: [100, 100] },
    );
    expect(c.liquidatedValueUsd).toBe(2_500_000);
  });

  it("marginfi / Jupiter Lend: restore to the threshold, per 1% past the liquidation price", () => {
    // wA 0.8, wL 1, premium 6%: each $ repaid restores 1 - 1.06 x 0.8 = 0.152 of weighted health.
    const m = restoreLiqCost("marginfi", { debtUsd: 10_000, wA: 0.8, wL: 1, rate: 0.06, upTo: true });
    expect(m.liquidatedValueUsd).toBeCloseTo(100 / 0.152, 9);
    expect(m.penaltyUsd).toBeCloseTo((100 / 0.152) * 0.06, 9);
    expect(m).toMatchObject({ partial: true, perPct: true, upTo: true });
    expect(liqCostText(m)).toBe("≈ $39 penalty · $658 repaid per 1% past");
    const j = restoreLiqCost("jlend", { debtUsd: 10_000, wA: 0.85, wL: 1, rate: 0.01 });
    expect(j.liquidatedValueUsd).toBeCloseTo(100 / (1 - 1.01 * 0.85), 9);
    // A high asset weight: a liquidation cannot restore it, all of the debt can go.
    const full = restoreLiqCost("marginfi", { debtUsd: 10_000, wA: 0.95, wL: 1, rate: 0.06 });
    expect(full).toMatchObject({ partial: false, liquidatedValueUsd: 10_000 });
    expect(full.penaltyUsd).toBeCloseTo(600, 9);
  });

  it("marginfi premium: max(receivership cap = max(FeeState max fee, 5%), classic fee share of the repaid debt)", () => {
    expect(marginfiPremium(0.06, [0.05]).rate).toBeCloseTo(0.06, 12);
    expect(marginfiPremium(null, [0.05]).rate).toBeCloseTo(0.05 / 0.95, 12);
    expect(marginfiPremium(0.1, []).rate).toBeCloseTo(0.1, 12);
  });

  it("missing inputs give 'not available', never a guessed number", () => {
    expect(kaminoLiqCost({ collateral: [], debt: [{ usd: 1, sol: false }], liqLtv: 0.8, debtUsd: 1, bfDebtUsd: 1, k: 1 }, { ...MAIN, collBonusBps: [], debtBonusBps: [100] }).penaltyUsd).toBeNull();
    expect(restoreLiqCost("marginfi", { debtUsd: 100, wA: NaN, wL: 1, rate: 0.05 }).penaltyUsd).toBeNull();
    expect(jupiterLiqCost({ sizeUsd: 0, maxLossUsd: 1, closeFeeUsd: 0, borrowFeeUsd: 0 }).penaltyUsd).toBeNull();
    expect(liqCostText(null)).toBeNull();
  });
});

describe("liquidation parameters decoded from recorded protocol bytes", () => {
  it("Kamino reserves: min / max / bad-debt bonus and the protocol's share; market close factor and limits; group max bonus", () => {
    const fx = load("lending/kamino.json");
    const byName = new Map(Object.entries(fx.reserves as Record<string, string>).map(([k, v]) => { const r = K.parseReserve(k, bytes(v)); return [r.name, r] as const; }));
    expect(byName.get("SOL")!.liqBonus).toEqual({ minBps: 100, maxBps: 1000, badDebtBps: 99, protocolFeePct: 50 });
    expect(byName.get("USDT")!.liqBonus).toMatchObject({ minBps: 100, protocolFeePct: 0 });
    expect(byName.get("lanternSOL")!.liqBonus!.maxBps).toBe(1500);
    expect(K.parseMarketLiq(bytes(fx.market))).toEqual({ closeFactor: 0.1, insolvencyLtv: 0.95, minFullUsd: 2, maxAtOnceUsd: 2_500_000 });
    const g = K.parseElevationGroups(bytes(fx.market));
    expect(g.get(1)!.maxBonusBps).toBe(500);
    expect(g.get(4)!.maxBonusBps).toBe(1000);
    expect(g.get(8)).toMatchObject({ lt: 0.95, maxBonusBps: 300 });
    expect(K.parseMarketLiq(new Uint8Array(100))).toBeNull();
  });

  it("marginfi: the banks' classic fees (default 2.5% + 2.5%) and the FeeState max fee (6%) at its PDA", () => {
    const fx = load("lending/marginfi.json");
    const fees = Object.entries(fx.banks as Record<string, string>).map(([k, v]) => M.parseBank(k, bytes(v)).liqFee!);
    // every recorded bank but one uses the defaults; one sets 2.5% + 1.9% (165 of 166 main-group banks are default on chain)
    expect(fees.filter((f) => Math.abs(f - 0.05) < 1e-12).length).toBe(fees.length - 1);
    expect(fees.find((f) => Math.abs(f - 0.05) > 1e-12)).toBeCloseTo(0.044, 6);
    const ev = load("liq-cost/events.json");
    expect(M.parseFeeStateMaxFee(bytes(ev.marginfi.feeState))).toBeCloseTo(0.06, 9);
    expect(M.parseFeeStateMaxFee(null)).toBeNull();
    expect(PublicKey.findProgramAddressSync([Buffer.from("feestate")], new PublicKey(M.MARGINFI_PROGRAM))[0].toBase58()).toBe(M.FEE_STATE);
  });

  it("Jupiter Lend: the vault's liquidation penalty", () => {
    const fx = load("lending/jlend.json");
    expect((fx.cases as any[]).map((c) => J.parseVaultConfig(bytes(c.vault.config)).liquidationPenalty)).toEqual([0.01, 0.05, 0.03, 0.03]);
  });

  it("GMTrade: the market's liquidation fee factor (SOL/USD[USDC-USDC]: 0.05%)", () => {
    const fx = load("gmtrade/sol-usdc.json");
    expect(decodeMarket(fx.market.pubkey, b64ToBytes(fx.market.data)).cfg.liquidationFeeFactor).toBe(50_000_000_000_000_000n);
  });
});

describe("rows carry the cost", () => {
  it("every recorded Jupiter position: penalty = size / max leverage (500x), the whole size closed", () => {
    let n = 0;
    for (const f of jupiterFixtures()) {
      for (const p of buildJupiterWallet(f.owner, f.slot, fixtureData(f), f.nowSec).positions) {
        const c = unifyJupiter(p, null).liqCost!;
        expect(c.penaltyUsd!).toBeCloseTo(p.sizeUsd / 500, 5);
        expect(c).toMatchObject({ liquidatedValueUsd: p.sizeUsd, partial: false });
        n++;
      }
    }
    expect(n).toBeGreaterThanOrEqual(10);
  });
});

describe("against recorded liquidations (test/fixtures/liq-cost/events.json)", () => {
  const ev = load("liq-cost/events.json");

  it("Kamino, 60 events: bonus = the predicted minimum bonus (56; 4 multi-reserve: below the worst pair); repaid = up to 10% of the debt (53 exactly)", () => {
    const minB = ev.kaminoMinBonusBps as Record<string, number>;
    let bonusEq = 0, atMax = 0, over = 0, bonusOver = 0;
    for (const e of ev.kamino as any[]) {
      const debtUsd = e.borrows.reduce((s: number, b: any) => s + b.usd, 0);
      const c = kaminoLiqCost(
        {
          collateral: e.deposits.map((d: any) => ({ usd: d.usd, sol: false })),
          debt: e.borrows.map((b: any) => ({ usd: b.usd, sol: false })),
          liqLtv: e.liqLtvPct / 100, debtUsd, bfDebtUsd: e.borrows.reduce((s: number, b: any) => s + b.bfUsd, 0), k: 1,
        },
        { ...MAIN, closeFactor: e.closeFactorPct / 100, maxAtOnceUsd: e.maxAtOnceUsd, collBonusBps: e.deposits.map((d: any) => minB[d.symbol]), debtBonusBps: e.borrows.map((b: any) => minB[b.symbol]) },
      );
      if (Math.round(c.penaltyRate! * 1e4) === e.bonusBps) bonusEq++;
      else expect(c.upTo, "only a multi-reserve obligation may get less than the worst pair").toBe(true);
      if (e.bonusBps > Math.round(c.penaltyRate! * 1e4)) bonusOver++;
      if (e.repaidUsd > c.liquidatedValueUsd! * 1.001) over++;
      if (Math.abs(e.repaidUsd / c.liquidatedValueUsd! - 1) < 0.002) atMax++;
    }
    expect(ev.kamino.length).toBe(60);
    expect(bonusEq).toBe(56);
    expect(bonusOver).toBe(0);
    expect(over).toBe(0); // never more than the predicted maximum
    expect(atMax).toBeGreaterThanOrEqual(53);
  });

  it("Jupiter Perps, 24 events: nothing returned; the fee kept is at most size / max leverage (median 97.6%)", () => {
    const f = jupiterFixtures().find((x) => x.api.length > 0)!;
    const sol = decodeCustody(fixtureData(f)[12]!); // the 12 position PDAs, then the custodies in CUSTODY_SYMBOLS order (SOL first)
    expect(sol.pool).toBe(decodeCustody(fixtureData(f)[13]!).pool);
    expect(Object.keys(CUSTODIES)).toContain("SOL");
    const maxLev = Number(sol.pricing.maxLeverage) / 1e4;
    expect(maxLev).toBe(500);
    const ratios: number[] = [];
    for (const e of ev.jupiter as any[]) {
      expect(e.returnedUsd).toBe(0);
      // the event's own accounting: collateral = liquidation fee + fees + loss
      expect(Math.abs(e.originalCollateralUsd - (e.liquidationFeeUsd + e.closeFeesUsd + e.lossUsd))).toBeLessThan(1e-5);
      const predicted = e.sizeUsd / maxLev;
      expect(e.liquidationFeeUsd).toBeLessThanOrEqual(predicted + 1e-6);
      ratios.push(e.liquidationFeeUsd / predicted);
    }
    expect(ratios.length).toBe(24);
    expect(median(ratios)).toBeGreaterThan(0.95);
    expect(Math.min(...ratios)).toBeGreaterThan(0.7);
  });

  it("GMTrade, 300 events: fee = size x the market's factor (300 of 300), whole position closed, collateral left returned", () => {
    for (const e of ev.gmtrade as any[]) {
      const c = gmtradeLiqCost({ sizeUsd: e.sizeUsd, liquidationFeeFactor: e.marketLiquidationFeeFactor });
      expect(Math.abs(c.penaltyUsd! / e.liquidationFeeUsd - 1)).toBeLessThan(1e-4);
      expect(e.sizeAfterUsd).toBe(0);
      expect(e.returnedUsd).toBeGreaterThan(0);
    }
    expect(ev.gmtrade.length).toBe(300);
  });

  // Premium here = (seized - repaid) / repaid valued at spot prices; the program caps it at its EMA prices, which differ
  // by up to ~0.4 pp (research K149): 34 of 36 within 6%, 2 at 6.33%.
  it("marginfi, 87 receivership events: since the 2026-10-12 fee change the premium stays at the 6% cap read now (± the spot / EMA gap)", () => {
    const cap = marginfiPremium(M.parseFeeStateMaxFee(bytes(ev.marginfi.feeState)), [0.05]).rate;
    const after = (ev.marginfi.events as any[]).filter((e) => e.afterFeeChange).map((e) => e.premiumUsd / e.repaidUsd);
    const before = (ev.marginfi.events as any[]).filter((e) => !e.afterFeeChange).map((e) => e.premiumUsd / e.repaidUsd);
    expect(after.length).toBeGreaterThan(10);
    for (const r of after) {
      expect(r).toBeGreaterThanOrEqual(0.05);
      expect(r).toBeLessThanOrEqual(cap + 0.004);
    }
    expect(after.filter((r) => r <= cap + 0.001).length).toBe(after.length - 2);
    expect(Math.max(...before)).toBeLessThan(0.1); // the cap was 10% before
  });

  it("Jupiter Lend, 1,609 events: reward / repaid = the vault's liquidation penalty in every one", () => {
    let n = 0;
    for (const [bps, g] of Object.entries(ev.jlend.byPenaltyBps as Record<string, { n: number; rates: Record<string, number> }>)) {
      expect(Object.keys(g.rates)).toEqual([(Number(bps) / 1e4).toFixed(5)]);
      n += g.n;
    }
    expect(n).toBe(1609);
  });
});

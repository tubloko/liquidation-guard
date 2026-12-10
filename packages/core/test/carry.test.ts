import { describe, expect, it } from "vitest";
import { decodeCustody } from "../src/jupiter/layout.ts";
import { CUSTODIES } from "../src/jupiter/constants.ts";
import { b64ToBytes } from "../src/jupiter/bytes.ts";
import { borrowAprPct, hourlyBorrowRate, instantHourlyCarryUsd, measuredHourlyRate, projectedCumulativeInterest, utilization } from "../src/risk-core/jupiterCarry.ts";
import { jupiterFixtures } from "./helpers.ts";

const f = jupiterFixtures()[0];
const custody = (k: keyof typeof CUSTODIES) => decodeCustody(b64ToBytes(f.accounts[CUSTODIES[k]]!));

describe("Jupiter carry (jump-rate curve, SP4)", () => {
  it("rates sit inside each custody's [min, max] APR band", () => {
    for (const k of ["SOL", "ETH", "BTC", "USDC"] as const) {
      const c = custody(k);
      const apr = borrowAprPct(c);
      expect(apr).toBeGreaterThanOrEqual(Number(c.jumpRateState.minRateBps) / 100 - 0.01);
      expect(apr).toBeLessThanOrEqual(Number(c.jumpRateState.maxRateBps) / 100 + 0.01);
      expect(utilization(c)).toBeGreaterThanOrEqual(0n);
    }
  });

  it("SP4 worked example: SOL at ~9.56% utilisation gives ~12.99% APR (14,828 x1e-9 per hour)", () => {
    const c = custody("SOL");
    // Same jump-rate parameters as on 2026-12-01; utilisation set to the SP4 sample (owned 4,693,600.88 / locked 448,633.50 SOL).
    const sp4 = { ...c, debt: 0n, borrowLendInterestsAccured: 0n, fundingRateState: { ...c.fundingRateState, hourlyFundingDbps: 0n }, assets: { owned: 4_693_600_880_000_000n, locked: 448_633_500_000_000n } };
    expect(hourlyBorrowRate(sp4)).toBe(14_828n);
    // $3,559,185.72 position -> $52.78/h
    expect(Number(instantHourlyCarryUsd({ sizeUsd: 3_559_185_720_945n, cumulativeInterestSnapshot: 0n }, sp4)) / 1e6).toBeCloseTo(52.78, 2);
  });

  it("projection only moves forward and only when time passed", () => {
    const c = custody("USDC");
    const t = c.fundingRateState.lastUpdate;
    expect(projectedCumulativeInterest(c, t)).toBe(c.fundingRateState.cumulativeInterestRate);
    expect(projectedCumulativeInterest(c, t + 3600n) > c.fundingRateState.cumulativeInterestRate).toBe(true);
  });

  it("measured rate needs a >= 5 min window", () => {
    expect(measuredHourlyRate({ cum: 0n, t: 0n }, { cum: 100n, t: 60n })).toBeNull();
    expect(measuredHourlyRate({ cum: 0n, t: 0n }, { cum: 14_828n, t: 3600n })).toBe(14_828);
    expect(measuredHourlyRate({ cum: 10n, t: 0n }, { cum: 5n, t: 3600n })).toBeNull();
  });
});

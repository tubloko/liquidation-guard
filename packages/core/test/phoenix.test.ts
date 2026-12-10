import { describe, expect, it } from "vitest";
import { lastHourFundingCost, parseTraderState, type FundingHourlyEvent } from "../src/phoenix/trader.ts";
import { liquidationPrice, marginBuffer } from "../src/risk-core/phoenixMath.ts";
import { unifyPhoenix } from "../src/risk-core/unify.ts";
import { readFixture } from "./helpers.ts";

const upnl: Record<string, number> = Object.fromEntries(
  (readFixture("phoenix", "markets-upnl.json") as { symbol: string; riskFactors: { upnlBps: number } }[]).map((m) => [m.symbol, m.riskFactors.upnlBps / 1e4]),
);
const states = [0, 1, 2, 3].map((i) => readFixture("phoenix", `trader-state-${i}.json`));

describe("Phoenix trader state parsing (SP3 fixtures, authorities anonymised)", () => {
  it("liquidation price per position equals the API margin block value", () => {
    let n = 0;
    for (const raw of states) {
      const acct = parseTraderState(raw, raw.authority, upnl);
      for (const sub of raw.snapshot.subaccounts) {
        for (const [sym, pm] of Object.entries<any>(sub.margin?.positions ?? {})) {
          const p = acct.positions.find((x) => x.subaccountIndex === sub.subaccountIndex && x.symbol === sym)!;
          expect(p).toBeTruthy();
          const v = Number(pm.liquidationPrice.value);
          expect(p.liquidationPriceUsd).toBe(v < 0 ? null : v / 10 ** pm.liquidationPrice.decimals);
          n++;
        }
      }
    }
    expect(n).toBeGreaterThanOrEqual(10);
  });

  it("USDC single-position accounts: closed form within 0.01% of the API (SP3: 0.0008%)", () => {
    for (const i of [0, 1]) {
      const acct = parseTraderState(states[i], "x", upnl);
      for (const p of acct.positions.filter((x) => x.liquidationPriceUsd !== null && x.symbol === "BTC")) {
        expect(Math.abs(p.liquidationPriceLocalUsd! - p.liquidationPriceUsd!) / p.liquidationPriceUsd!).toBeLessThan(1e-4);
      }
    }
  });

  it("closed form agrees within 0.5% on spot-collateral cross account, except positions next to resting orders (SP3 +3.1% case)", () => {
    const acct = parseTraderState(states[2], "x", upnl);
    const priced = acct.positions.filter((p) => p.liquidationPriceUsd !== null && p.liquidationPriceLocalUsd !== null);
    expect(priced.length).toBeGreaterThan(5);
    const within = priced.filter((p) => Math.abs(p.liquidationPriceLocalUsd! - p.liquidationPriceUsd!) / p.liquidationPriceUsd! < 0.005);
    expect(within.length / priced.length).toBeGreaterThan(0.9);
  });

  it("marginBuffer crosses zero at the closed-form liquidation price", () => {
    const acct = parseTraderState(states[1], "x", upnl);
    const p = acct.positions.find((x) => x.liquidationPriceLocalUsd !== null)!;
    const L = liquidationPrice(p.mathInputs)!;
    const dir = p.side === "long" ? -1 : 1;
    expect(marginBuffer(p.mathInputs, L - dir * L * 0.001)).toBeGreaterThan(0);
    expect(marginBuffer(p.mathInputs, L + dir * L * 0.001)).toBeLessThan(0);
  });

  it("unified row: distance, state, account label", () => {
    const acct = parseTraderState(states[1], "x", upnl);
    const p = acct.positions[0];
    const u = unifyPhoenix(p, { costUsdH: 0.0879 });
    expect(u.venue).toBe("phoenix");
    expect(u.account).toBe(p.isolated ? `isolated #${p.subaccountIndex}` : "cross");
    expect(u.distance).toBeCloseTo((p.markPriceUsd! - p.liquidationPriceUsd!) / p.markPriceUsd! * (p.side === "long" ? 1 : -1), 9);
    expect(u.burnMethod).toBe("last-hour");
  });
});

describe("Phoenix last-hour funding", () => {
  const ev = (o: Partial<FundingHourlyEvent>): FundingHourlyEvent => ({
    timestamp: 1796140800, symbol: "BTC", fundingPayment: "-0.087856", fundingRatePercentage: "0.001245", positionSize: "0.1156", positionSide: "Long", ...o,
  });
  it("payment -0.0879 for a long = cost +0.0879/h; uses the newest hour", () => {
    const r = lastHourFundingCost([ev({}), ev({ timestamp: 1796137200, fundingPayment: "-0.5" })], "BTC", "long", 0.1156);
    expect(r).toEqual({ costUsdH: 0.087856, timestamp: 1796140800 });
  });
  it("no event for the symbol -> null", () => {
    expect(lastHourFundingCost([ev({})], "SOL", "long", 1)).toBeNull();
  });
});

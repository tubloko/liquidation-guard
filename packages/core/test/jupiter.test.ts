import { describe, expect, it } from "vitest";
import { buildJupiterWallet } from "../src/jupiter/positions.ts";
import { walletPositionPdas } from "../src/jupiter/pdas.ts";
import { liquidationPrice, pnlBeforeFeesUsd, collateralForTargetLiq } from "../src/risk-core/jupiterMath.ts";
import { decodeCustody, decodePosition } from "../src/jupiter/layout.ts";
import { CUSTODIES } from "../src/jupiter/constants.ts";
import { b64ToBytes } from "../src/jupiter/bytes.ts";
import { fixtureData, jupiterFixtures } from "./helpers.ts";

const fixtures = jupiterFixtures();

describe("Jupiter wallet read vs perps-api.jup.ag (recorded fixtures)", () => {
  it("has fixtures with positions", () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(5);
    expect(fixtures.reduce((n, f) => n + f.api.length, 0)).toBeGreaterThanOrEqual(10);
  });

  for (const f of fixtures) {
    it(`${f.owner.slice(0, 8)}: same position set, size/collateral exact, liq and borrow within $0.01`, () => {
      const w = buildJupiterWallet(f.owner, f.slot, fixtureData(f), f.nowSec);
      expect(new Set(w.positions.map((p) => p.pubkey))).toEqual(new Set(f.api.map((a) => a.positionPubkey)));
      for (const a of f.api) {
        const p = w.positions.find((x) => x.pubkey === a.positionPubkey)!;
        expect(p.side).toBe(a.side);
        expect(p.sizeUsd).toBeCloseTo(Number(a.sizeUsdDelta) / 1e6, 6);
        expect(p.collateralUsd).toBeCloseTo(Number(a.collateralUsd) / 1e6, 6);
        expect(Math.abs(p.entryPrice - Number(a.entryPrice))).toBeLessThanOrEqual(0.005 + 1e-9);
        // The API rounds liquidationPrice to cents and computes it a moment after our read.
        expect(Math.abs(p.liquidationPrice - Number(a.liquidationPrice))).toBeLessThanOrEqual(0.01);
        // Borrow accrues every second; allow the accrual of a few seconds between our read and the API call.
        expect(Math.abs(p.borrowFeeUsd - Number(a.borrowFees) / 1e6)).toBeLessThanOrEqual(0.01 + (p.instantBurnUsdH! / 3600) * 5);
        expect(p.instantBurnUsdH).toBeGreaterThan(0);
      }
    });
  }

  it("empty wallet -> empty list, no error", () => {
    const f = fixtures.find((x) => x.owner.startsWith("1111"))!;
    expect(buildJupiterWallet(f.owner, f.slot, fixtureData(f), f.nowSec).positions).toEqual([]);
  });

  it("PDAs derived for the owner include every API position", () => {
    for (const f of fixtures) {
      const keys = new Set(walletPositionPdas(f.owner).map((k) => k.pubkey));
      for (const a of f.api) expect(keys.has(a.positionPubkey)).toBe(true);
    }
  });
});

describe("Jupiter liquidation math properties", () => {
  const cases = fixtures.flatMap((f) =>
    walletPositionPdas(f.owner)
      .filter((k) => f.accounts[k.pubkey])
      .map((k) => ({
        p: decodePosition(b64ToBytes(f.accounts[k.pubkey]!)),
        c: decodeCustody(b64ToBytes(f.accounts[CUSTODIES[k.market]]!)),
        cc: decodeCustody(b64ToBytes(f.accounts[CUSTODIES[k.collateral]]!)),
        nowSec: BigInt(f.nowSec),
      }))
      .filter((x) => x.p.sizeUsd > 0n),
  );

  it("more collateral never moves the liquidation price toward the mark", () => {
    expect(cases.length).toBeGreaterThan(5);
    for (const { p, c, cc, nowSec } of cases) {
      let prev = liquidationPrice(p, c, cc, { nowSec }).liquidationPrice;
      for (const add of [1n, 1_000_000n, 100_000_000n, 10_000_000_000n, 1_000_000_000_000n]) {
        const next = liquidationPrice(p, c, cc, { nowSec, collateralDeltaUsd: add }).liquidationPrice;
        if (p.side === "long") expect(next <= prev).toBe(true);
        else expect(next >= prev).toBe(true);
        prev = next;
      }
    }
  });

  it("later time (more accrued borrow) never moves the liquidation price away from the mark", () => {
    for (const { p, c, cc, nowSec } of cases) {
      const a = liquidationPrice(p, c, cc, { nowSec }).liquidationPrice;
      const b = liquidationPrice(p, c, cc, { nowSec: nowSec + 86_400n }).liquidationPrice;
      if (p.side === "long") expect(b >= a).toBe(true);
      else expect(b <= a).toBe(true);
    }
  });

  it("collateralForTargetLiq inverts liquidationPrice (within 1 cent)", () => {
    for (const { p, c, cc, nowSec } of cases) {
      const base = liquidationPrice(p, c, cc, { nowSec }).liquidationPrice;
      const target = p.side === "long" ? (base * 9n) / 10n : (base * 11n) / 10n;
      const add = collateralForTargetLiq(p, c, cc, target, { nowSec });
      const got = liquidationPrice(p, c, cc, { nowSec, collateralDeltaUsd: add }).liquidationPrice;
      expect(Number(got - target) / 1e6).toBeLessThanOrEqual(0.01);
      expect(Number(got - target) / 1e6).toBeGreaterThanOrEqual(-0.01);
    }
  });

  it("PnL sign follows side", () => {
    const long = { side: "long" as const, price: 100_000_000n, sizeUsd: 1_000_000_000n };
    expect(pnlBeforeFeesUsd(long, 110_000_000n)).toBe(100_000_000n);
    expect(pnlBeforeFeesUsd({ ...long, side: "short" }, 110_000_000n)).toBe(-100_000_000n);
  });
});

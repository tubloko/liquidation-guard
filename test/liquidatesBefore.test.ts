// M6: the slider tile and the positions table use one definition of "liquidates before you".
import { describe, expect, it } from "vitest";
import { aggregate, type LiqPoint } from "../lib/data/aggregate";
import { aheadInQueue } from "@kroklabs/core/map/queries";
import { liquidatesBefore } from "@kroklabs/core/risk-core/whatIf";

const T0 = Date.parse("2026-12-01T12:00:00Z");

describe("M6 slider and table use one definition", () => {
  const pts: LiqPoint[] = [];
  for (let p = 60; p <= 99; p += 0.7) pts.push({ side: "long", liq: p, sizeUsd: 1000 + p, collateralUsd: 100 });
  for (let p = 101; p <= 140; p += 0.9) pts.push({ side: "short", liq: p, sizeUsd: 800 + p, collateralUsd: 80 });
  const m = aggregate("TEST", pts, 100, { generatedAt: new Date(T0).toISOString(), slot: 1, scannedAccounts: pts.length });

  it("at the mark, the slider tile equals the table's 'Liquidates first' (long and short)", () => {
    for (const [side, liq] of [["long", 82.3], ["long", 70], ["short", 117.4], ["short", 131]] as const) {
      const table = aheadInQueue(m, side, 100, liq);
      const { beyond, ...slider } = liquidatesBefore(m, side, 100, liq, 100);
      expect(beyond).toBe(false);
      expect(slider).toEqual(table);
      expect(table.n).toBeGreaterThan(0);
    }
  });
  it("moving toward the liquidation price only shrinks the number; past it, it is the full table number", () => {
    const full = aheadInQueue(m, "long", 100, 75);
    const mid = liquidatesBefore(m, "long", 100, 75, 90);
    expect(mid.n).toBeLessThan(full.n);
    const past = liquidatesBefore(m, "long", 100, 75, 70);
    expect(past.beyond).toBe(true);
    expect({ usd: past.usd, n: past.n }).toEqual(full);
  });
});

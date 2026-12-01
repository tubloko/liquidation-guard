import { describe, expect, it } from "vitest";
import { distance, unifyJupiter } from "../lib/risk-core/unify";
import { riskState } from "../lib/risk-core/types";
import type { JupiterPosition } from "../lib/jupiter/positions";

const jp: JupiterPosition = {
  pubkey: "P", market: "SOL", collateral: "SOL", side: "long", sizeUsd: 1000, collateralUsd: 100, entryPrice: 100,
  liquidationPrice: 91, borrowFeeUsd: 1, closeFeeUsd: 0.6, instantBurnUsdH: 0.015, core: null,
};

describe("unified rows", () => {
  it("distance sign by side", () => {
    expect(distance("long", 100, 90)).toBeCloseTo(0.1);
    expect(distance("short", 100, 110)).toBeCloseTo(0.1);
    expect(distance("long", null, 90)).toBeNull();
  });
  it("risk states at boundaries", () => {
    expect(riskState(0)).toBe("liquidated");
    expect(riskState(0.0999)).toBe("risk");
    expect(riskState(0.1)).toBe("safe");
    expect(riskState(null)).toBe("unknown");
  });
  it("Jupiter: measured carry preferred over instant; PnL after fees", () => {
    const u = unifyJupiter(jp, 95, { SOL: { rate: 15_000, windowMin: 30 } });
    expect(u.burnMethod).toBe("measured");
    expect(u.burnPerHourUsd).toBeCloseTo(0.015);
    expect(u.pnlUsd).toBeCloseTo(-50 - 1.6);
    expect(u.state).toBe("risk");
    const v = unifyJupiter(jp, 95);
    expect(v.burnMethod).toBe("instant");
  });
});

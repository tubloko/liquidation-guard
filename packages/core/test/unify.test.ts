import { describe, expect, it } from "vitest";
import { distance, unifyJupiter } from "../src/risk-core/unify.ts";
import { riskState } from "../src/risk-core/types.ts";
import type { JupiterPosition } from "../src/jupiter/positions.ts";

const jp: JupiterPosition = {
  pubkey: "P", market: "SOL", collateral: "SOL", side: "long", sizeUsd: 1000, collateralUsd: 100, entryPrice: 100,
  liquidationPrice: 91, borrowFeeUsd: 1, closeFeeUsd: 0.6, maxLossUsd: 11.6, instantBurnUsdH: 0.015, core: null,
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

import { measuredRates } from "../src/risk-core/carryWindow.ts";

describe("measured carry window", () => {
  const cur = { SOL: { cum: 1_000_000n, t: 10_000n } };
  it("prefers the snapshot sample when 5 min..3 h older", () => {
    const r = measuredRates(cur, { SOL: { cum: 1_000_000n - 14_828n, t: 10_000n - 3600n } }, { SOL: cur.SOL });
    expect(r.SOL).toEqual({ rate: 14_828, windowMin: 60 });
  });
  it("falls back to the session sample; none when both windows are too short or too long", () => {
    expect(measuredRates(cur, { SOL: { cum: 0n, t: -100_000n } }, { SOL: { cum: 1_000_000n - 1_000n, t: 10_000n - 600n } }).SOL?.windowMin).toBe(10);
    expect(measuredRates(cur, {}, { SOL: { cum: 999_990n, t: 9_990n } }).SOL).toBeUndefined();
  });
});

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { aggregate, niceStep, type LiqPoint } from "../lib/data/aggregate";
import { isMapIndex, isMarketMap } from "@kroklabs/core/map/schema";
import { aheadInQueue, bucketTotals, liquidatedWithin } from "@kroklabs/core/map/queries";
import { BASE58_ADDR } from "./helpers";

const meta = { generatedAt: "2026-12-01T00:00:00.000Z", slot: 1, scannedAccounts: 10 };

describe("map aggregation", () => {
  it("niceStep picks 1/2/2.5/5 x 10^k", () => {
    expect(niceStep(0.18)).toBe(0.2);
    expect(niceStep(150)).toBe(200);
    expect(niceStep(4.2)).toBe(5);
    expect(niceStep(2.3)).toBe(2.5);
  });

  const pts: LiqPoint[] = [
    { side: "long", liq: 90, sizeUsd: 1000, collateralUsd: 100 },
    { side: "long", liq: 95, sizeUsd: 500, collateralUsd: 50 },
    { side: "long", liq: 10, sizeUsd: 7, collateralUsd: 7 }, // overflow below
    { side: "short", liq: 105, sizeUsd: 300, collateralUsd: 30 },
    { side: "short", liq: 400, sizeUsd: 9, collateralUsd: 9 }, // overflow above
  ];
  const m = aggregate("TEST", pts, 100, meta);

  it("buckets + overflow equal the totals", () => {
    const t = bucketTotals(m);
    expect(t.long).toEqual({ usd: m.totals.long.usd, n: m.totals.long.n });
    expect(t.short).toEqual({ usd: m.totals.short.usd, n: m.totals.short.n });
    expect(m.totals.long).toEqual({ usd: 1507, n: 3, collateralUsd: 157 });
    expect(isMarketMap(m)).toBe(true);
  });

  it("liquidatedWithin / aheadInQueue", () => {
    expect(liquidatedWithin(m, 100, 0.06).long).toEqual({ usd: 500, n: 1 });
    expect(liquidatedWithin(m, 100, 0.11).long).toEqual({ usd: 1500, n: 2 });
    expect(liquidatedWithin(m, 100, 0.06).short).toEqual({ usd: 300, n: 1 });
    expect(aheadInQueue(m, "long", 100, 90)).toEqual({ usd: 500, n: 1 });
    expect(aheadInQueue(m, "short", 100, 110)).toEqual({ usd: 300, n: 1 });
  });
});

describe("published snapshot files (public/data fallback)", () => {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public", "data");
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".json")) : [];
  it("exist and validate", () => {
    expect(files).toContain("index.json");
    for (const s of ["SOL", "BTC", "ETH"]) {
      const m = JSON.parse(fs.readFileSync(path.join(dir, `map-${s}.json`), "utf8"));
      expect(isMarketMap(m)).toBe(true);
      const t = bucketTotals(m);
      expect(Math.abs(t.long.usd - m.totals.long.usd)).toBeLessThanOrEqual(m.buckets.length + 2);
      expect(t.long.n).toBe(m.totals.long.n);
      expect(t.short.n).toBe(m.totals.short.n);
      expect(fs.statSync(path.join(dir, `map-${s}.json`)).size).toBeLessThan(150_000);
    }
    expect(isMapIndex(JSON.parse(fs.readFileSync(path.join(dir, "index.json"), "utf8")))).toBe(true);
  });
  it("contain no wallet or position addresses", () => {
    for (const f of files) expect(fs.readFileSync(path.join(dir, f), "utf8")).not.toMatch(BASE58_ADDR);
  });
});

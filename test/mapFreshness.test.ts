// M1: market-map snapshot age handling.
import { describe, expect, it } from "vitest";
import { mapFreshness, usableMaps, MAP_EXPIRED_MS, MAP_STALE_MS } from "../lib/data/freshness";

const T0 = Date.parse("2026-12-01T12:00:00Z");

describe("M1 map snapshot freshness", () => {
  it("fresh / stale / expired / unknown", () => {
    const at = new Date(T0).toISOString();
    expect(mapFreshness(at, T0 + 60_000).level).toBe("fresh");
    expect(mapFreshness(at, T0 + MAP_STALE_MS + 1).level).toBe("stale");
    expect(mapFreshness(at, T0 + MAP_EXPIRED_MS + 1).level).toBe("expired");
    expect(mapFreshness(undefined, T0).level).toBe("unknown");
    expect(mapFreshness("garbage", T0).ageMs).toBeNull();
  });
  it("usableMaps drops expired and undated snapshots, keeps stale ones (they carry an age label)", () => {
    const iso = (ms: number) => new Date(T0 - ms).toISOString();
    const out = usableMaps({ SOL: { generatedAt: iso(60_000) }, BTC: { generatedAt: iso(MAP_STALE_MS + 1) }, ETH: { generatedAt: iso(MAP_EXPIRED_MS + 1) }, X: { generatedAt: "" } }, T0);
    expect(Object.keys(out).sort()).toEqual(["BTC", "SOL"]);
  });
});


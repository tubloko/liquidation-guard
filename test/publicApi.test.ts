// Public levels API v0 (lib/publicApi, app/api/v0/levels): schema, aggregates only (no addresses, no Jupiter API
// price re-served), sums that match the snapshot, cache and CORS headers, the per-network limit, the routes.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lendingLevels, perpsLevels, LENDING_CACHE, PERPS_CACHE, type LendingLevels, type PerpsLevels } from "../lib/publicApi/levels";
import { limited } from "../lib/publicApi/serve";
import { isMarketMap, type MarketMap } from "@kroklabs/core/map/schema";
import { parseLendingMap } from "../lib/data/lendingSchema";
import { bucketTotals } from "@kroklabs/core/map/queries";
import { TokenBucket } from "../lib/rpc/edgeGuard";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f: string) => JSON.parse(fs.readFileSync(path.join(ROOT, f), "utf8"));
const perpsMap = read("public/data/map-SOL.json") as MarketMap;
const lendMap = parseLendingMap(read("public/data/lending-SOL.json"))!;
const B58 = /[1-9A-HJ-NP-Za-km-z]{32,44}/;

describe("perps levels", () => {
  const at = Date.parse(perpsMap.generatedAt) + 10 * 60_000;
  const p: PerpsLevels = perpsLevels(perpsMap, at);
  it("stable shape: version, dataset, asOf, freshness, source, attribution, terms", () => {
    expect(isMarketMap(perpsMap)).toBe(true);
    expect(Object.keys(p)).toEqual(["version", "dataset", "market", "asOf", "ageSeconds", "freshness", "slot", "unit", "grid", "buckets", "outsideGrid", "totals", "scannedAccounts", "source", "attribution", "terms", "docs"]);
    expect(p).toMatchObject({ version: "v0", dataset: "perps-liquidation-levels", market: "SOL", asOf: perpsMap.generatedAt, ageSeconds: 600, freshness: "fresh", unit: "USD", docs: "/developers" });
    expect(p.attribution).toContain("Powered by Jupiter");
    expect(p.terms).toMatch(/hello@kroklabs\.com/);
    expect(perpsLevels(perpsMap, Date.parse(perpsMap.generatedAt) + 7 * 3_600_000).freshness).toBe("expired");
  });
  it("aggregates only: no address, and the Jupiter API mark price is not re-served", () => {
    const s = JSON.stringify(p);
    expect(s).not.toMatch(B58);
    expect(s).not.toContain(String(perpsMap.mark));
    expect(p).not.toHaveProperty("mark");
  });
  it("buckets: clean edges on the grid, sums equal the snapshot's", () => {
    expect(p.buckets.length).toBe(perpsMap.buckets.length);
    for (const b of p.buckets) {
      expect(String(b.from)).not.toMatch(/\d{9,}/);
      expect(b.to - b.from).toBeCloseTo(perpsMap.step, 9);
    }
    const sum = (f: (b: PerpsLevels["buckets"][number]) => number) => p.buckets.reduce((a, b) => a + f(b), 0);
    const o = p.outsideGrid;
    const want = bucketTotals(perpsMap);
    expect(sum((b) => b.long.usd) + o.below.long.usd + o.above.long.usd).toBe(want.long.usd);
    expect(sum((b) => b.long.positions) + o.below.long.positions + o.above.long.positions).toBe(want.long.n);
    expect(sum((b) => b.short.positions) + o.below.short.positions + o.above.short.positions).toBe(want.short.n);
    expect(p.totals.long.positions).toBe(perpsMap.totals.long.n);
  });
});

describe("lending levels", () => {
  const at = Date.parse(lendMap.generatedAt) + 3_600_000;
  const l: LendingLevels = lendingLevels(lendMap, at);
  it("stable shape, per-protocol summaries, no addresses", () => {
    expect(l).toMatchObject({ version: "v0", dataset: "lending-liquidation-levels", market: "SOL", unit: "USD", freshness: "fresh", referencePrice: lendMap.mark, minDebtUsd: lendMap.minDebtUsd });
    expect(Object.keys(l.protocols).sort()).toEqual(["jlend", "kamino", "marginfi"]);
    expect(l.protocols.kamino).toMatchObject({ name: "Kamino (main market)", stale: false });
    expect(l.source.venues).toEqual(["Kamino (main market)", "marginfi", "Jupiter Lend"]);
    expect(JSON.stringify(l)).not.toMatch(B58);
    expect(lendingLevels(lendMap, Date.parse(lendMap.generatedAt) + 25 * 3_600_000).freshness).toBe("expired");
  });
  it("debt sums equal the snapshot's", () => {
    const n = l.buckets.reduce((a, b) => a + b.solFalls.borrowers, 0) + l.outsideGrid.below.solFalls.borrowers + l.outsideGrid.above.solFalls.borrowers;
    expect(n).toBe(bucketTotals(lendMap).long.n);
    expect(l.totals.solFalls.borrowers).toBe(lendMap.totals.long.n);
  });
});

describe("per-network limit", () => {
  const req = (ip: string) => new Request("http://localhost/api/v0/levels/perps/sol", { headers: { "x-forwarded-for": ip } });
  it("429 with Retry-After and no-store over the limit; other networks unaffected", async () => {
    const b = new TokenBucket(2, 0.5);
    expect(limited(req("198.51.100.5"), 0, b)).toBeNull();
    expect(limited(req("198.51.100.5"), 0, b)).toBeNull();
    const r = limited(req("198.51.100.5"), 0, b)!;
    expect(r.status).toBe(429);
    expect(r.headers.get("retry-after")).toBe("2");
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("access-control-allow-origin")).toBe("*");
    expect(limited(req("198.51.100.6"), 0, b)).toBeNull();
    expect(limited(req("198.51.100.5"), 2000, b)).toBeNull();
  });
});

describe("routes", () => {
  beforeEach(() => {
    vi.resetModules();
    // The data branch is unreachable: the routes fall back to the copy bundled with the deployment.
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 503 })));
  });
  afterEach(() => vi.unstubAllGlobals());
  const get = (url: string) => new Request(url, { headers: { "x-forwarded-for": "192.0.2.10" } });
  const params = (market: string) => ({ params: Promise.resolve({ market }) });

  it("GET perps/sol: 200, CORS *, cached 5 min at the CDN", async () => {
    const route = await import("../app/api/v0/levels/perps/[market]/route");
    const r = await route.GET(get("http://localhost/api/v0/levels/perps/sol"), params("sol"));
    expect(r.status).toBe(200);
    expect(r.headers.get("access-control-allow-origin")).toBe("*");
    expect(r.headers.get("cache-control")).toBe(PERPS_CACHE);
    expect(PERPS_CACHE).toContain("s-maxage=300");
    const j = await r.json();
    expect(j).toMatchObject({ version: "v0", market: "SOL", asOf: perpsMap.generatedAt });
    expect(JSON.stringify(j)).not.toMatch(B58);
    expect((await route.GET(get("http://localhost/api/v0/levels/perps/BTC"), params("BTC"))).status).toBe(200);
    const nf = await route.GET(get("http://localhost/api/v0/levels/perps/doge"), params("doge"));
    expect(nf.status).toBe(404);
    expect(nf.headers.get("cache-control")).toBe("no-store");
    const pre = route.OPTIONS();
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-methods")).toBe("GET, OPTIONS");
  });
  it("GET lending/sol: 200, cached 30 min at the CDN; other markets 404", async () => {
    const route = await import("../app/api/v0/levels/lending/[market]/route");
    const r = await route.GET(get("http://localhost/api/v0/levels/lending/sol"), params("sol"));
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe(LENDING_CACHE);
    expect(LENDING_CACHE).toContain("s-maxage=1800");
    expect(r.headers.get("access-control-allow-origin")).toBe("*");
    expect((await r.json()).dataset).toBe("lending-liquidation-levels");
    expect((await route.GET(get("http://localhost/api/v0/levels/lending/btc"), params("btc"))).status).toBe(404);
  });
});

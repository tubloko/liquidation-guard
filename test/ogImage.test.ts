// Dynamic link card for /map/[symbol]: the numbers it shows, and the route rendering a PNG with sane cache headers.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CARD_CACHE_CONTROL, FALLBACK_CACHE_CONTROL, cardBars, cardModel } from "../lib/og/mapCard";
import { clearCardCache } from "../lib/og/cardCache";
import { isMarketMap, type MarketMap } from "@kroklabs/core/map/schema";
import { isLendingMap, type LendingMap } from "../lib/data/lendingSchema";
import { liquidatedWithin } from "@kroklabs/core/map/queries";
import { fmtUsd } from "../lib/format";

const dataDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public", "data");
const read = (f: string) => JSON.parse(fs.readFileSync(path.join(dataDir, f), "utf8"));
const sol: MarketMap = read("map-SOL.json");
const lending: LendingMap = read("lending-SOL.json");
const at = (m: { generatedAt: string }, minutes: number) => Date.parse(m.generatedAt) + minutes * 60_000;

describe("card model", () => {
  it("shows the snapshot's own 5% / 10% numbers, perps and lending", () => {
    expect(isMarketMap(sol) && isLendingMap(lending)).toBe(true);
    const m = cardModel(sol, lending, at(sol, 5));
    expect(m.symbol).toBe("SOL");
    expect(m.stale).toBe(false);
    expect(m.hasLending).toBe(true);
    const w5 = liquidatedWithin(sol, sol.mark, 0.05);
    const l10 = liquidatedWithin(lending, sol.mark, 0.1);
    expect(m.moves[0]).toMatchObject({ pct: 0.05, longs: fmtUsd(w5.long.usd, { compact: true }), shorts: fmtUsd(w5.short.usd, { compact: true }) });
    expect(m.moves[1].down).toBe(fmtUsd(l10.long.usd, { compact: true }));
    expect(m.footer).toContain("Powered by Jupiter");
  });
  it("bars: 48 bins over mark ± 25%, one linear scale in 0..1", () => {
    const bars = cardBars(sol, lending, sol.mark);
    expect(bars).toHaveLength(48);
    const all = bars.flatMap((b) => [b.long, b.short, b.down, b.up]);
    expect(Math.max(...all)).toBeCloseTo(1, 10);
    expect(Math.min(...all)).toBeGreaterThanOrEqual(0);
    // longs sit below the mark (left half), shorts above it (right half)
    expect(bars.slice(0, 24).some((b) => b.long > 0)).toBe(true);
    expect(bars.slice(24).some((b) => b.short > 0)).toBe(true);
  });
  it("a snapshot older than 6 h is flagged stale (the route then shows no numbers)", () => {
    expect(cardModel(sol, null, at(sol, 7 * 60)).stale).toBe(true);
    expect(cardModel(sol, null, at(sol, 45)).footer).toMatch(/45 min old/);
  });
  it("an invalid or future generatedAt never throws and counts as stale", () => {
    for (const generatedAt of ["not a date", "", "2026-13-45T99:00:00Z", "3026-01-01T00:00:00.000Z"]) {
      const m = cardModel({ ...sol, generatedAt }, lending, at(sol, 5));
      expect(m.stale, generatedAt).toBe(true);
      expect(m.footer).not.toMatch(/Invalid|NaN/);
    }
  });
  it("lending levels the mark has already passed are left out of the card's bars; junk entries count as 0", () => {
    const step = sol.mark / 100;
    const l = { ...lending, start: 0, step, nBuckets: 200, buckets: [[104, 9e9, 1, 0, 0], [96, 0, 0, 9e9, 1], [90, 1e6, 1, 0, 0], [110, 0, 0, 1e6, 1], [101, "x", 1, null, 0]] } as unknown as LendingMap;
    const bars = cardBars({ ...sol, buckets: [] }, l, sol.mark);
    expect(bars.slice(24).every((b) => b.down === 0)).toBe(true);
    expect(bars.slice(0, 24).every((b) => b.up === 0)).toBe(true);
    expect(bars.some((b) => b.down > 0) && bars.some((b) => b.up > 0)).toBe(true);
    expect(bars.flatMap((b) => [b.long, b.short, b.down, b.up]).every(Number.isFinite)).toBe(true);
  });
});

describe("/map/[symbol] metadata", () => {
  it("has its own og: / twitter: title and description (not the site's wallet-cockpit text)", async () => {
    const { generateMetadata } = await import("../app/map/[symbol]/page");
    const m = await generateMetadata({ params: Promise.resolve({ symbol: "sol" }) });
    expect(m.openGraph?.title).toBe("SOL liquidation map · Krok Labs");
    expect(m.openGraph?.description).toContain("Kamino");
    expect((m.twitter as { card?: string })?.card).toBe("summary_large_image");
    expect(m.twitter?.title).toBe("SOL liquidation map · Krok Labs");
    const b = await generateMetadata({ params: Promise.resolve({ symbol: "btc" }) });
    expect(b.openGraph?.description).toContain("Jupiter Perps BTC");
  });
});

describe("opengraph-image route", () => {
  beforeEach(() => clearCardCache());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  const stub = (map: unknown, lend: unknown, urls: string[] = []) =>
    vi.stubGlobal("fetch", (async (u: string) => {
      urls.push(String(u));
      if (String(u).endsWith("/map-SOL.json")) return new Response(JSON.stringify(map), { status: 200 });
      if (String(u).endsWith("/lending-SOL.json")) return new Response(JSON.stringify(lend), { status: 200 });
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch);
  const redated = (now: number) => {
    const fresh = { ...sol, generatedAt: new Date(now - 4 * 60_000).toISOString() };
    const freshLending = { ...lending, generatedAt: fresh.generatedAt, protocols: Object.fromEntries(Object.entries(lending.protocols).map(([k, p]) => [k, p && { ...p, generatedAt: fresh.generatedAt }])) };
    return { fresh, freshLending };
  };
  it("renders a 1200x630 PNG from the latest snapshot with cache headers", async () => {
    // The data branch answers with the bundled snapshot re-dated to "now".
    const now = Date.now();
    const fresh = { ...sol, generatedAt: new Date(now - 4 * 60_000).toISOString() };
    const freshLending = { ...lending, generatedAt: fresh.generatedAt, protocols: Object.fromEntries(Object.entries(lending.protocols).map(([k, p]) => [k, p && { ...p, generatedAt: fresh.generatedAt }])) };
    const urls: string[] = [];
    vi.stubGlobal("fetch", (async (u: string) => {
      urls.push(String(u));
      if (String(u).endsWith("/map-SOL.json")) return new Response(JSON.stringify(fresh), { status: 200 });
      if (String(u).endsWith("/lending-SOL.json")) return new Response(JSON.stringify(freshLending), { status: 200 });
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch);
    const { default: Image, size, contentType } = await import("../app/map/[symbol]/opengraph-image");
    expect(size).toEqual({ width: 1200, height: 630 });
    expect(contentType).toBe("image/png");
    const res = await Image({ params: Promise.resolve({ symbol: "sol" }) });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toBe(CARD_CACHE_CONTROL);
    const png = new Uint8Array(await res.arrayBuffer());
    expect([...png.slice(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(new DataView(png.buffer).getUint32(16)).toBe(1200);
    expect(new DataView(png.buffer).getUint32(20)).toBe(630);
    expect(urls.some((u) => u.includes("perps-api.jup.ag"))).toBe(false); // no live Jupiter API call: snapshot mark only
  }, 30_000);
  it("unknown market or unavailable snapshot: a generic card, still a PNG, short cache", async () => {
    vi.stubGlobal("fetch", (async () => new Response("x", { status: 500 })) as unknown as typeof fetch);
    const { default: Image } = await import("../app/map/[symbol]/opengraph-image");
    const res = await Image({ params: Promise.resolve({ symbol: "DOGE" }) });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toBe(FALLBACK_CACHE_CONTROL);
  }, 30_000);
  it("a snapshot with an invalid generatedAt gives the generic card, not an error", async () => {
    const { freshLending } = redated(Date.now());
    stub({ ...sol, generatedAt: "not a date" }, freshLending);
    const { default: Image } = await import("../app/map/[symbol]/opengraph-image");
    const res = await Image({ params: Promise.resolve({ symbol: "SOL" }) });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toBe(FALLBACK_CACHE_CONTROL);
    expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(1000);
  }, 30_000);
  it("renders once per market per instance: repeated requests (any query string) reuse the PNG", async () => {
    const urls: string[] = [];
    const { fresh, freshLending } = redated(Date.now());
    stub(fresh, freshLending, urls);
    const { default: Image } = await import("../app/map/[symbol]/opengraph-image");
    const a = new Uint8Array(await (await Image({ params: Promise.resolve({ symbol: "sol" }) })).arrayBuffer());
    const n = urls.length;
    const b = new Uint8Array(await (await Image({ params: Promise.resolve({ symbol: "SOL" }) })).arrayBuffer());
    expect(urls.length).toBe(n);
    expect(b).toEqual(a);
  }, 30_000);
});

describe("home card (app/opengraph-image.tsx)", () => {
  it("names no venue: the tagline covers perps and lending", () => {
    const src = fs.readFileSync(path.join(dataDir, "..", "..", "app", "opengraph-image.tsx"), "utf8");
    expect(src).not.toMatch(/Jupiter Perps \+ Phoenix/);
    expect(src).toContain("<OgTagline />");
  });
});

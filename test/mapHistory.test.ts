// Map history and cascade replay (/map/[symbol]): history file parsing and the collector's append rules, the time
// lookups, replay accumulation, the biggest walls, the shareable URL state, and the link cards of shared URLs.
// Fixtures: the real SOL data of 2026-12-04 (the -24% day) from the `data` branch: the row file and three hourly maps.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addHourlyMap, addIndexDay, biggestMove, daysBetween, hourFloor, mapAt, parseHistoryIndex, parseMapDay, parseRows, pricePath, rowAt,
  type HistoryRow, type MapDay,
} from "../lib/data/history";
import { frameAt, replayFrames, replaySummary, replayWindow } from "../lib/data/replay";
import { walls } from "../lib/data/walls";
import { sumInRange } from "@kroklabs/core/map/queries";
import { aggregate } from "../lib/data/aggregate";
import type { MarketMap } from "@kroklabs/core/map/schema";
import {
  ANY_TIME, MAX_REPLAY_MS, fmtRangeLabel, fmtWhen, fmtWhenLabel, historyMeta, historyPath, parseAtView, parseReplayView, parseWhen,
} from "../lib/data/historyUrl";
import { clearHistoryCache, historyReader, loadMapAt, loadReplay, type HistoryReader } from "../lib/data/fetchHistory";
import { atCardModel, replayCardModel, PAST_CARD_CACHE_CONTROL } from "../lib/og/historyCard";
import { atCardResponse, replayCardResponse } from "../lib/og/historyRoutes";
import { clearCardCache } from "../lib/og/cardCache";
import { CARD_CACHE_CONTROL, FALLBACK_CACHE_CONTROL } from "../lib/og/mapCard";
import { MapBody } from "../components/map/MapView";
import LiquidationHistogram from "../components/map/LiquidationHistogram";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "history");
const readFx = (f: string) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
const rows: HistoryRow[] = parseRows(readFx("SOL-2026-12-04.json"))!;
const day: MapDay = parseMapDay(readFx("maps-SOL-2026-12-04.json"))!;
const T = (iso: string) => Date.parse(iso);
const map22 = day.maps.find((m) => m.generatedAt.startsWith("2026-12-04T22"))!;

/** A small synthetic map: longs at 90 / 95 (below a 100 mark), shorts at 105 / 110. */
function synth(generatedAt: string, mark = 100): MarketMap {
  return aggregate(
    "SOL",
    [
      { side: "long", liq: 90.1, sizeUsd: 1000, collateralUsd: 100 },
      { side: "long", liq: 95.1, sizeUsd: 500, collateralUsd: 50 },
      { side: "long", liq: 95.15, sizeUsd: 250, collateralUsd: 25 },
      { side: "short", liq: 105.1, sizeUsd: 300, collateralUsd: 30 },
      { side: "short", liq: 110.1, sizeUsd: 700, collateralUsd: 70 },
    ],
    mark,
    { generatedAt, slot: 1, scannedAccounts: 5 },
  );
}
const row = (t: string, mark: number, longUsd = 0): HistoryRow => ({ t, mark, long: { usd: longUsd, n: 1, collateralUsd: 0 }, short: { usd: 0, n: 0, collateralUsd: 0 } });

describe("history files", () => {
  it("the real row file parses whole; bad rows are dropped, the rest sorted", () => {
    expect(rows.length).toBe(171);
    expect(rows[0].t < rows[rows.length - 1].t).toBe(true);
    const mixed = parseRows([row("2026-12-04T02:00:00Z", 2), { t: "x", mark: 1 }, null, { ...row("2026-12-04T01:00:00Z", 1), mark: -1 }, row("2026-12-04T01:00:00Z", 1)])!;
    expect(mixed.map((r) => r.mark)).toEqual([1, 2]);
    expect(parseRows({ not: "an array" })).toBeNull();
  });
  it("the hourly map file keeps only valid maps (finite buckets), sorted", () => {
    expect(day.maps.map((m) => m.generatedAt.slice(11, 13))).toEqual(["00", "22", "23"]);
    const bad = { ...map22, buckets: [[1, "x", 1, 0, 0]] };
    const d = parseMapDay({ schema: 1, market: "SOL", day: "2026-12-04", maps: [map22, bad, { nope: 1 }] })!;
    expect(d.maps).toHaveLength(1);
    expect(parseMapDay({ schema: 2, market: "SOL", day: "2026-12-04", maps: [] })).toBeNull();
    expect(parseMapDay({ schema: 1, market: "SOL", day: "2026-13-40", maps: [] })).toBeNull();
  });
  it("collector: the first map of each UTC hour is kept, a new hour is appended, another day starts a new file", () => {
    const a = addHourlyMap(null, synth("2026-12-04T10:03:00.000Z"))!;
    expect(a.day).toBe("2026-12-04");
    expect(addHourlyMap(a, synth("2026-12-04T10:53:00.000Z"))).toBeNull(); // same hour: unchanged
    const b = addHourlyMap(a, synth("2026-12-04T11:02:00.000Z"))!;
    expect(b.maps.map((m) => m.generatedAt.slice(11, 16))).toEqual(["10:03", "11:02"]);
    const c = addHourlyMap(b, synth("2026-12-05T00:01:00.000Z"))!;
    expect(c.day).toBe("2026-12-05");
    expect(c.maps).toHaveLength(1);
    expect(addHourlyMap("garbage", synth("2026-12-04T10:03:00.000Z"))!.maps).toHaveLength(1);
    // no address-like string is ever added (the workflow refuses to publish one)
    expect(JSON.stringify(b)).not.toMatch(/[1-9A-HJ-NP-Za-km-z]{32,}/);
  });
  it("collector: the days index lists each day once, sorted, per market and kind", () => {
    let idx = addIndexDay(null, "SOL", "rows", "2026-12-04", "t1");
    idx = addIndexDay(idx, "SOL", "rows", "2026-12-03", "t2");
    idx = addIndexDay(idx, "SOL", "rows", "2026-12-04", "t3");
    idx = addIndexDay(idx, "BTC", "maps", "2026-12-04", "t4");
    expect(idx.markets.SOL).toEqual({ rows: ["2026-12-03", "2026-12-04"], maps: [] });
    expect(idx.markets.BTC.maps).toEqual(["2026-12-04"]);
    expect(idx.generatedAt).toBe("t4");
    expect(parseHistoryIndex({ schema: 1, markets: { SOL: { rows: ["2026-12-04", "bad", "2026-12-04"] } } })!.markets.SOL).toEqual({ rows: ["2026-12-04"], maps: [] });
    expect(parseHistoryIndex(null)).toBeNull();
  });
  it("the collector writes hourly maps and the index only through these rules (backward compatible: the row file is unchanged)", () => {
    const src = fs.readFileSync(path.join(dir, "..", "..", "..", "scripts", "snapshot.ts"), "utf8");
    expect(src).toContain("addHourlyMap(readJson(mf), map)");
    expect(src).toContain('rows.push({ t: generatedAt, slot, mark, long: map.totals.long, short: map.totals.short });');
    expect(src).toMatch(/history", "maps", `\$\{market\}-\$\{day\}\.json`/);
  });
});

describe("time lookups", () => {
  it("mapAt: the map of the hour, else the nearest within 75 min before, else after", () => {
    expect(mapAt(day.maps, T("2026-12-04T22:00:00Z"))).toBe(map22);
    expect(mapAt(day.maps, T("2026-12-04T22:59:00Z"))).toBe(map22);
    expect(mapAt(day.maps, T("2026-12-04T00:00:00Z"))!.generatedAt).toMatch(/T00:09/); // after, same hour
    expect(mapAt(day.maps, T("2026-12-04T01:30:00Z"))).toBeNull(); // 00:09 is 81 min before, 22:01 far after
    expect(mapAt(day.maps, T("2026-12-04T01:10:00Z"))!.generatedAt).toMatch(/T00:09/);
    expect(mapAt([], 0)).toBeNull();
  });
  it("daysBetween, pricePath, rowAt, hourFloor", () => {
    expect(daysBetween(T("2026-12-03T23:00:00Z"), T("2026-12-05T01:00:00Z"))).toEqual(["2026-12-03", "2026-12-04", "2026-12-05"]);
    expect(daysBetween(5, 1)).toEqual([]);
    const p = pricePath(rows, T("2026-12-04T22:00:00Z"), T("2026-12-04T23:00:00Z"));
    expect(p.length).toBeGreaterThan(4);
    expect(p.every((q, i) => i === 0 || q.t > p[i - 1].t)).toBe(true);
    expect(rowAt(rows, T("2026-12-04T12:00:00Z"))).not.toBeNull();
    expect(rowAt(rows, T("2026-12-06T12:00:00Z"))).toBeNull();
    expect(hourFloor(T("2026-12-04T22:41:13Z"))).toBe(T("2026-12-04T22:00:00Z"));
  });
  it("biggestMove finds the Dec 4 drop: 00:35 peak to 23:09 low, about -24%", () => {
    const m = biggestMove(rows)!;
    expect(new Date(m.from).toISOString()).toMatch(/^2026-12-04T00:3/);
    expect(new Date(m.to).toISOString()).toMatch(/^2026-12-04T23:0/);
    expect(m.pct).toBeCloseTo(-0.242, 2);
    expect(biggestMove([row("2026-12-04T00:00:00Z", 100), row("2026-12-04T01:00:00Z", 102)])).toBeNull(); // under 5%
    expect(biggestMove([row("2026-12-04T00:00:00Z", 100), row("2026-12-04T01:00:00Z", 110)])!.pct).toBeCloseTo(0.1, 10);
  });
});

describe("cascade replay", () => {
  const m = synth("2026-12-04T10:00:00.000Z");
  const pts = (marks: number[]) => marks.map((mark, i) => ({ t: T("2026-12-04T10:00:00Z") + (i + 1) * 600_000, mark }));
  it("accumulates longs on the way down once, never gives them back, and counts shorts on the way up", () => {
    const f = replayFrames(m, pts([98, 94, 97, 89, 104, 111]));
    expect(f).toHaveLength(7);
    expect(f[0]).toMatchObject({ mark: 100, long: { usd: 0 }, short: { usd: 0 } });
    expect(f[1].long.usd).toBe(0); // 98: nothing between 98 and 100
    expect(f[2].long).toEqual({ usd: 750, n: 2 }); // 94: the 95.1 and 95.15 longs
    expect(f[3].long.usd).toBe(750); // bounce to 97: running low stays 94
    expect(f[4].long).toEqual({ usd: 1750, n: 3 }); // 89: the 90.1 long too
    expect(f[5].short.usd).toBe(0); // 104: the 105.1 short's bucket (midpoint 105.125) is not reached
    expect(f[6].short).toEqual({ usd: 1000, n: 2 });
    for (let i = 1; i < f.length; i++) expect(f[i].long.usd).toBeGreaterThanOrEqual(f[i - 1].long.usd);
  });
  it("points before the map are ignored; the totals equal the bucket sums over the path's range", () => {
    const f = replayFrames(m, [{ t: T("2026-12-04T09:00:00Z"), mark: 50 }, ...pts([93])]);
    expect(f).toHaveLength(2);
    expect(f[1].long).toEqual(sumInRange(m, 93, 100).long);
  });
  it("real Dec 4 22:01 -> 23:59: the start map's longs between the low and the start, and the measured OI drop", () => {
    const f = replayFrames(map22, pricePath(rows, T(map22.generatedAt), T("2026-12-04T23:59:59Z")));
    const s = replaySummary(f, rows)!;
    expect(s.startMark).toBeCloseTo(60.46, 1);
    expect(s.lo).toBeCloseTo(52.64, 1);
    expect(s.long).toEqual(sumInRange(map22, s.lo, s.startMark).long);
    expect(s.long.usd).toBeGreaterThan(5e6); // a cascade: millions of longs sat in the way
    expect(s.oi!.longFrom - s.oi!.longTo).toBeGreaterThan(10e6); // long OI fell from ~$41.6M to ~$25M
  });
  it("frameAt walks the path evenly in time; replayWindow fits the path in the map page's windows", () => {
    const f = replayFrames(m, pts([98, 94, 97]));
    expect(frameAt(f, 0)).toBe(f[0]);
    expect(frameAt(f, 1)).toBe(f[3]);
    expect(frameAt(f, 0.5)!.t).toBeLessThanOrEqual(f[2].t);
    expect(frameAt([], 0.5)).toBeNull();
    expect(replayWindow(100, 94, 101)).toBe(0.1);
    expect(replayWindow(100, 80, 101)).toBe(0.25);
    expect(replayWindow(60.46, 52.64, 60.5)).toBe(0.25);
    expect(replayWindow(100, 20, 300)).toBe(0.5);
  });
});

describe("biggest walls", () => {
  it("largest clusters ahead of the mark, both sides, without overlap, sorted by size", () => {
    const w = walls(synth("2026-12-04T10:00:00.000Z"), 100);
    expect(w.map((x) => [x.side, x.usd])).toEqual([["long", 1000], ["long", 750], ["short", 700], ["short", 300]]);
    expect(w[0].dist).toBeLessThan(0);
    expect(w[2].dist).toBeGreaterThan(0);
    expect(w[1].n).toBe(2);
    expect(w[1].price).toBeGreaterThan(95);
    expect(w[1].price).toBeLessThan(95.5);
  });
  it("real map: five walls, longs below and shorts above the mark, spans never overlap", () => {
    const w = walls(map22, map22.mark);
    expect(w).toHaveLength(5);
    for (const x of w) expect(x.side === "long" ? x.price < map22.mark : x.price > map22.mark).toBe(true);
    for (const a of w) for (const b of w) if (a !== b && a.side === b.side) expect(a.hi <= b.lo || b.hi <= a.lo).toBe(true);
    expect(walls(map22, 0)).toEqual([]);
  });
});

describe("URL state", () => {
  const NOW = T("2026-12-09T20:00:00Z");
  it("time tokens: hour or hour+minute, UTC; invalid dates are refused", () => {
    expect(parseWhen("2026-12-04T22")).toBe(T("2026-12-04T22:00:00Z"));
    expect(parseWhen("2026-12-04T2350")).toBe(T("2026-12-04T23:50:00Z"));
    for (const bad of ["2026-02-30T10", "2026-12-04T24", "2026-12-04T2260", "2026-12-04", "2026-12-04T22:00", "x", 5, undefined]) expect(parseWhen(bad), String(bad)).toBeNull();
    expect(fmtWhen(T("2026-12-04T22:00:59Z"))).toBe("2026-12-04T22");
    expect(fmtWhen(T("2026-12-04T23:09:12Z"))).toBe("2026-12-04T2309");
    for (const t of ["2026-12-04T22", "2026-12-04T0105"]) expect(fmtWhen(parseWhen(t)!)).toBe(t);
  });
  it("views: inside the history (from 2026-12-01, not in the future), replays up to 7 days, end after start", () => {
    expect(parseAtView("2026-12-04T14", NOW)).toEqual({ kind: "at", at: T("2026-12-04T14:00:00Z") });
    expect(parseAtView("2026-11-30T23", NOW)).toBeNull();
    expect(parseAtView("2026-12-10T14", NOW)).toBeNull();
    expect(parseAtView("2026-12-10T14", ANY_TIME)).not.toBeNull(); // pages are cached: they do not use the clock
    expect(parseReplayView("2026-12-04T00", "2026-12-04T2310", NOW)).toEqual({ kind: "replay", from: T("2026-12-04T00:00:00Z"), to: T("2026-12-04T23:10:00Z") });
    expect(parseReplayView("2026-12-04T10", "2026-12-04T10", NOW)).toBeNull();
    expect(parseReplayView("2026-12-04T10", "2026-12-04T09", NOW)).toBeNull();
    expect(parseReplayView("2026-12-01T00", "2026-12-09T00", NOW)).toBeNull();
    expect(MAX_REPLAY_MS).toBe(7 * 86_400_000);
  });
  it("paths and labels round-trip", () => {
    const at = { kind: "at" as const, at: T("2026-12-04T14:00:00Z") };
    const rp = { kind: "replay" as const, from: T("2026-12-04T00:00:00Z"), to: T("2026-12-04T23:10:00Z") };
    expect(historyPath("SOL", { kind: "live" })).toBe("/map/SOL");
    expect(historyPath("SOL", at)).toBe("/map/SOL/at/2026-12-04T14");
    expect(historyPath("SOL", rp)).toBe("/map/SOL/replay/2026-12-04T00/2026-12-04T2310");
    const [, , , , a, b] = historyPath("SOL", rp).split("/");
    expect(parseReplayView(a, b, NOW)).toEqual(rp);
    expect(fmtWhenLabel(at.at)).toBe("Dec 4 14:00 UTC");
    expect(fmtRangeLabel(rp.from, rp.to)).toBe("Dec 4 00:00 → 23:10 UTC");
    expect(fmtRangeLabel(T("2026-12-03T22:00:00Z"), rp.to)).toBe("Dec 3 22:00 → Dec 4 23:10 UTC");
    expect(historyMeta("SOL", rp).title).toBe("SOL cascade replay · Dec 4 00:00 → 23:10 UTC");
  });
  it("the share routes exist with their own link cards; their pages do not read the clock (cacheable)", () => {
    const app = path.join(dir, "..", "..", "..", "app", "map", "[symbol]");
    for (const f of ["at/[at]/page.tsx", "at/[at]/opengraph-image.tsx", "replay/[from]/[to]/page.tsx", "replay/[from]/[to]/opengraph-image.tsx"]) expect(fs.existsSync(path.join(app, f)), f).toBe(true);
    for (const f of ["at/[at]/page.tsx", "replay/[from]/[to]/page.tsx"]) {
      const src = fs.readFileSync(path.join(app, f), "utf8");
      expect(src).not.toContain("Date.now()");
      expect(src).toContain("ANY_TIME");
      expect(src).toContain("generateStaticParams");
    }
  });
});

/** A reader over the fixtures (and nothing else). */
const fxReader = (calls: string[] = []): HistoryReader => ({
  index: async () => null,
  rows: async (s, d) => (calls.push(`rows ${s} ${d}`), s === "SOL" && d === "2026-12-04" ? rows : null),
  maps: async (s, d) => (calls.push(`maps ${s} ${d}`), s === "SOL" && d === "2026-12-04" ? day : null),
});

describe("history reads", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    clearHistoryCache();
  });
  it("loadMapAt / loadReplay pick the hour's map and the rows from it to the end", async () => {
    expect((await loadMapAt(fxReader(), "SOL", T("2026-12-04T22:30:00Z")))!.generatedAt).toBe(map22.generatedAt);
    expect(await loadMapAt(fxReader(), "SOL", T("2026-12-04T12:00:00Z"))).toBeNull();
    const r = (await loadReplay(fxReader(), "SOL", T("2026-12-04T22:00:00Z"), T("2026-12-04T23:59:00Z")))!;
    expect(r.map).toBe(map22);
    expect(r.rows.length).toBe(171);
  });
  it("browser reader: a 404 is null, a past day is fetched once, a server error is retried on the next call", async () => {
    const urls: string[] = [];
    let fail = true;
    vi.stubGlobal("fetch", (async (u: string) => {
      urls.push(String(u));
      if (String(u).endsWith("/history/SOL-2026-12-04.json")) return new Response(JSON.stringify(readFx("SOL-2026-12-04.json")), { status: 200 });
      if (String(u).endsWith("/history/maps/SOL-2026-12-04.json")) {
        if (fail) return (fail = false), new Response("x", { status: 500 });
        return new Response(JSON.stringify(readFx("maps-SOL-2026-12-04.json")), { status: 200 });
      }
      return new Response("nope", { status: 404 });
    }) as unknown as typeof fetch);
    const r = historyReader(fetch, 1000);
    expect(await r.index()).toBeNull();
    expect((await r.rows("SOL", "2026-12-04"))!.length).toBe(171);
    expect((await r.rows("SOL", "2026-12-04"))!.length).toBe(171);
    expect(urls.filter((u) => u.endsWith("/history/SOL-2026-12-04.json"))).toHaveLength(1);
    await expect(r.maps("SOL", "2026-12-04")).rejects.toThrow();
    expect((await r.maps("SOL", "2026-12-04"))!.maps).toHaveLength(3);
    expect(await r.maps("SOL", "2026-12-03")).toBeNull();
    expect(urls.every((u) => u.includes("/history/"))).toBe(true);
  });
});

describe("link cards of shared URLs", () => {
  beforeEach(() => clearCardCache());
  it("replay card: the move, the longs the start map had in the way, OI change, the passed bars greyed", () => {
    const m = replayCardModel(map22, rows, T("2026-12-04T23:59:59Z"))!;
    expect(m.title).toBe(`SOL −${((1 - m.summary.endMark / m.summary.startMark) * 100).toFixed(1)}%`);
    expect(m.summary.lo).toBeCloseTo(52.64, 1);
    expect(m.range).toBe("Dec 4 22:01 → 23:59 UTC");
    expect(m.price).toMatch(/^\$60\.\d+ → \$5\d\.\d+ · low \$52\.\d+/);
    expect(m.oi).toMatch(/^\$41\.\d+M → \$2\d\.\d+M$/);
    expect(m.bars).toHaveLength(48);
    expect(m.bars.some((b) => b.goneLong && b.long > 0)).toBe(true);
    expect(m.bars.every((b) => !b.goneShort || b.short >= 0)).toBe(true);
    expect(m.endAt).toBeLessThan(0.5);
    expect(m.footer).toContain("Powered by Jupiter");
    expect(replayCardModel(map22, [], T("2026-12-04T23:59:59Z"))).toBeNull(); // no path: no card
  });
  it("hour card: that hour's map titled with its time, never flagged stale", () => {
    const m = atCardModel(map22);
    expect(m.title).toBe("SOL map · Dec 4 22:01 UTC");
    expect(m.stale).toBe(false);
    expect(m.footer).toContain("Powered by Jupiter");
  });
  it("routes: a PNG with a day-long CDN cache for a past time, the generic card (short cache) when there is no data", async () => {
    const calls: string[] = [];
    const png = async (r: Response) => new Uint8Array(await r.arrayBuffer());
    const a = await replayCardResponse("sol", "2026-12-04T22", "2026-12-04T2359", fxReader(calls));
    expect(a.headers.get("content-type")).toBe("image/png");
    expect(a.headers.get("cache-control")).toBe(PAST_CARD_CACHE_CONTROL);
    const bytes = await png(a);
    expect([...bytes.slice(1, 4)]).toEqual([0x50, 0x4e, 0x47]);
    expect(new DataView(bytes.buffer).getUint32(16)).toBe(1200);
    // the same key again: served from the instance memo, no reads
    const n = calls.length;
    await replayCardResponse("SOL", "2026-12-04T22", "2026-12-04T2359", fxReader(calls));
    expect(calls.length).toBe(n);
    const at = await atCardResponse("SOL", "2026-12-04T22", fxReader());
    expect(at.headers.get("cache-control")).toBe(PAST_CARD_CACHE_CONTROL);
    const none = await atCardResponse("SOL", "2026-12-04T12", fxReader());
    expect(none.headers.get("cache-control")).toBe(FALLBACK_CACHE_CONTROL);
    const bad = await replayCardResponse("DOGE", "2026-12-04T22", "2026-12-04T2359", fxReader());
    expect(bad.headers.get("cache-control")).toBe(FALLBACK_CACHE_CONTROL);
    expect(CARD_CACHE_CONTROL).not.toBe(PAST_CARD_CACHE_CONTROL);
  }, 30_000);
});

describe("map page in history mode", () => {
  const html = (history: Parameters<typeof MapBody>[0]["history"], mark = map22.mark) =>
    renderToStaticMarkup(createElement(MapBody, { symbol: "SOL", map: map22, mark, liveOk: true, lending: null, series: "perps", win: 0.25, nowMs: T("2026-12-09T20:00:00Z"), history, onHistory: () => {} }));
  it("a stored hour: its time instead of the age, 'Mark' instead of 'Live mark', no stale warning", () => {
    const h = html({ label: "Dec 4 22:01 UTC" });
    expect(h).toContain('data-testid="map-time"');
    expect(h).toContain("Dec 4 22:01 UTC");
    expect(h).not.toContain("Live mark");
    expect(h).not.toContain("older than 30 min");
    expect(h).toContain("History");
    expect(h).toContain('data-testid="map-walls"');
  });
  it("live: the History button and the age as before", () => {
    const h = html(null);
    expect(h).toContain("Live mark");
    expect(h).toContain('aria-expanded="false"');
  });
  it("a replay frame: the covered stretch is shaded and the passed bars fade", () => {
    const swept = { start: map22.mark, lo: 55, hi: map22.mark };
    const chart = renderToStaticMarkup(createElement(LiquidationHistogram, { map: map22, mark: 55, center: map22.mark, swept }));
    expect(chart).toContain('data-testid="replay-swept"');
    expect(chart).toContain('opacity="0.3"');
    expect(chart).toContain("faded = liquidated on the way");
    const live = renderToStaticMarkup(createElement(LiquidationHistogram, { map: map22, mark: map22.mark }));
    expect(live).not.toContain("replay-swept");
  });
});

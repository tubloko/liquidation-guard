// /map/SOL rendering (server-side render of the loaded view): the perps map is the default and does not depend on the
// lending file. Malformed, partial or expired lending files still render the perps map; lending elements only appear
// in the Lending / Both views; levels the mark has passed are faded; the lending error boundary falls back.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MapBody, type MapBodyProps } from "../components/map/MapView";
import LiquidationHistogram from "../components/map/LiquidationHistogram";
import LendingBoundary from "../components/map/LendingBoundary";
import { parseLendingMap, type LendingMap } from "../lib/data/lendingSchema";
import type { MarketMap } from "../lib/data/mapSchema";

const dataDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public", "data");
const read = (f: string) => JSON.parse(fs.readFileSync(path.join(dataDir, f), "utf8"));
const NOW = Date.parse("2026-12-04T12:00:00Z");
const at = (ms: number) => new Date(ms).toISOString();
const perps: MarketMap = { ...read("map-SOL.json"), generatedAt: at(NOW - 5 * 60_000) };
/** The bundled lending file, re-dated to `ageMs` before NOW (every part too). */
const lendingRaw = (ageMs = 60 * 60_000): any => {
  const l = read("lending-SOL.json");
  l.generatedAt = at(NOW - ageMs);
  for (const p of Object.values(l.protocols) as any[]) if (p) p.generatedAt = l.generatedAt;
  return l;
};
const render = (p: Partial<MapBodyProps>) =>
  renderToStaticMarkup(
    createElement(MapBody, { symbol: "SOL", map: perps, mark: perps.mark, liveOk: true, lending: null, series: "perps", win: 0.25, nowMs: NOW, ...p }),
  );
/** The perps map is on the page: its chart title, its long / short bars and the clusters table. */
const expectPerps = (html: string) => {
  expect(html).toContain("5% move");
  expect(html).toContain('data-testid="move-5"');
  expect(html).toContain("url(#g-SOL-l)");
  expect(html).toContain("url(#g-SOL-s)");
  expect(html).toContain("Largest long clusters");
  expect(html).not.toContain("below the mark");
  expect(html).toContain("Powered by Jupiter");
};
const LENDING_ONLY = ["5% SOL move", "· lending ", "By protocol", "Debt with a SOL trigger", "Lending levels"];

describe("/map/SOL view", () => {
  it("default (perps) view: no lending tiles, age line or notes even when lending data is loaded; the toggle is offered", () => {
    const html = render({ lending: parseLendingMap(lendingRaw()) });
    expectPerps(html);
    expect(html).toContain("Position size by liquidation price");
    for (const t of LENDING_ONLY) expect(html).not.toContain(t);
    expect(html).toMatch(/aria-label="Series"/);
    expect(html).not.toContain("url(#g-SOL-d)");
  });
  it("Lending and Both views show the lending tiles, age, notes (with the JLP line) and series", () => {
    for (const series of ["lending", "both"] as const) {
      const html = render({ lending: parseLendingMap(lendingRaw()), series });
      for (const t of LENDING_ONLY) expect(html).toContain(t);
      expect(html).toContain("with a JLP leg");
      expect(html).toContain("var(--lend-down)");
    }
    expectPerps(render({ lending: parseLendingMap(lendingRaw()), series: "both" }));
  });
  it("malformed lending files: the perps map renders, nothing lending-specific does", () => {
    const broken: unknown[] = [
      null,
      "not json",
      { ...lendingRaw(), schema: 9 },
      { ...lendingRaw(), step: -1 },
      { ...lendingRaw(), protocols: { kamino: { buckets: [[1, "x", 1, 0, 0]] }, marginfi: null, jlend: 3 } },
    ];
    for (const raw of broken) {
      const lending = parseLendingMap(raw);
      expect(lending).toBeNull();
      const html = render({ lending, series: "both" });
      expectPerps(html);
      expect(html).toContain("Position size by liquidation price");
      expect(html).not.toMatch(/aria-label="Series"/);
      for (const t of LENDING_ONLY) expect(html).not.toContain(t);
    }
  });
  it("partial lending file (one part bad, one missing): the rest renders next to the perps map", () => {
    const raw = lendingRaw();
    raw.protocols.kamino.buckets[0] = [0, 1, 2];
    raw.protocols.jlend = null;
    const lending = parseLendingMap(raw)!;
    expect(lending.protocols.kamino).toBeNull();
    expect(lending.protocols.marginfi).not.toBeNull();
    const html = render({ lending, series: "both" });
    expectPerps(html);
    expect(html).toContain("5% SOL move");
    expect(html).toContain("unavailable");
  });
  it("copy review: stat strip, coverage lines, no method prose, Pro alerts only when sign-ups are on", () => {
    const html = render({ lending: parseLendingMap(lendingRaw()), series: "both" });
    expect(html).toContain('data-testid="map-stats"');
    expect(html).not.toContain("wcard-f");
    expect(html).toContain("positions beyond ±50% are not drawn.");
    expect(html).toContain('href="/method#map"');
    expect(html).toMatch(/Not drawn: [\d,]+ borrowers \(\$[\d.]+[KMB]?\) with a JLP leg; [\d,]+ unpriced\./);
    expect(html).toContain("warnline");
    for (const gone of ["Each bar sums", "How the lending levels are computed", "perps-api.jup.ag", "Pro alerts", "decoded from chain", "linear scale"]) expect(html).not.toContain(gone);
    expect(render({ waitlistEnabled: true })).toContain("Pro alerts");
    expect(render({ liveOk: false, liveFailed: true })).toContain("live price unavailable: snapshot mark shown");
    expect(render({ liveOk: false })).toContain("Powered by Jupiter");
  });
  it("legend: full wording on the map page; compact charts show the short names and keep the wording for screen readers", () => {
    const chart = (compact: boolean) => renderToStaticMarkup(createElement(LiquidationHistogram, { map: perps, mark: perps.mark, compact }));
    expect(chart(false)).toContain("<span>liquidated if price falls</span>");
    expect(chart(false)).toContain("tallest bar ");
    expect(chart(true)).toContain('<span class="sr-only">liquidated if price falls</span>');
    expect(chart(true)).toContain('<span class="sr-only">liquidated if price rises</span>');
    expect(chart(true)).not.toContain("tallest bar ");
  });
  it("expired lending (older than 24 h): perps only", () => {
    const html = render({ lending: parseLendingMap(lendingRaw(25 * 3_600_000)), series: "both" });
    expectPerps(html);
    expect(html).not.toMatch(/aria-label="Series"/);
  });
});

describe("lending levels the mark has passed (N8)", () => {
  const lend = (buckets: [number, number, number, number, number][]): LendingMap =>
    ({ ...parseLendingMap(lendingRaw())!, start: 0, step: 1, nBuckets: 400, buckets }) as LendingMap;
  const svg = (l: LendingMap, mode: "lending" | "both" | "perps") =>
    renderToStaticMarkup(createElement(LiquidationHistogram, { map: perps, mark: 100, windowPct: 0.25, height: 300, lending: l, mode }));
  it("a 'SOL falls' level above the mark and a 'SOL rises' level below it are faded and captioned", () => {
    const crossed = svg(lend([[110, 5e6, 3, 0, 0], [90, 0, 0, 4e6, 2]]), "lending");
    expect(crossed).toContain('opacity="0.3"');
    expect(crossed).toContain("faded = already passed");
    const ok = svg(lend([[90, 5e6, 3, 0, 0], [110, 0, 0, 4e6, 2]]), "lending");
    expect(ok).not.toContain('opacity="0.3"');
    expect(ok).not.toContain("faded =");
    expect(svg(lend([[110, 5e6, 3, 0, 0]]), "perps")).not.toContain("faded =");
  });
});

describe("LendingBoundary", () => {
  it("a throw in a lending element shows the fallback and reports once; a new snapshot resets it", () => {
    expect(LendingBoundary.getDerivedStateFromError()).toEqual({ failed: true });
    const onError = vi.fn();
    const b = new LendingBoundary({ children: "lending", fallback: "perps only", resetKey: 1, onError });
    expect(b.render()).toBe("lending");
    b.state = { ...b.state, ...LendingBoundary.getDerivedStateFromError() };
    b.componentDidCatch(new Error("boom"));
    expect(b.render()).toBe("perps only");
    expect(onError).toHaveBeenCalledTimes(1);
    expect(LendingBoundary.getDerivedStateFromProps({ children: null, resetKey: 1 }, b.state)).toBeNull();
    expect(LendingBoundary.getDerivedStateFromProps({ children: null, resetKey: 2 }, b.state)).toEqual({ failed: false, key: 2 });
    expect(new LendingBoundary({ children: "x" }).state.failed).toBe(false);
    const quiet = new LendingBoundary({ children: "x" });
    quiet.state = { failed: true, key: undefined };
    expect(quiet.render()).toBeNull();
  });
});

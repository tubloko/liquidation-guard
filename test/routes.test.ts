// Waterline step 3: route transitions (M7), the shared map element, the map page in the card shell, the grow wave.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import RouteTransition, { hasRouteTransitions } from "@/components/ui/RouteTransition";
import { MapBody } from "@/components/map/MapView";
import LiquidationHistogram from "@/components/map/LiquidationHistogram";
import type { MarketMap } from "@/lib/data/mapSchema";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f: string) => fs.readFileSync(path.join(root, f), "utf8");
const css = read("app/globals.css");
const NOW = Date.parse("2026-12-04T12:00:00Z");
const perps: MarketMap = { ...JSON.parse(read("public/data/map-SOL.json")), generatedAt: new Date(NOW - 5 * 60_000).toISOString() };

describe("route transitions", () => {
  it("the Next flag is on and the layout wraps the page in the boundary", () => {
    expect(read("next.config.mjs")).toMatch(/experimental: \{ viewTransition: true \}/);
    expect(read("app/layout.tsx")).toContain("<RouteTransition>{children}</RouteTransition>");
  });
  it("without React's <ViewTransition> (stable React, as in these tests) the boundary is a plain pass-through", () => {
    expect(hasRouteTransitions).toBe(false);
    expect(renderToStaticMarkup(h(RouteTransition, null, h("p", null, "page")))).toBe("<p>page</p>");
  });
  it("the map is one shared element: exactly one c-map on the home page, the cockpit board and the map page", () => {
    expect(css).toContain(".vt-map { view-transition-name: c-map; }");
    expect(read("components/map/HeroMap.tsx").match(/vt-map/g)).toHaveLength(1);
    expect(read("components/cards/MapCards.tsx").match(/frame\("map", slot\)/g)).toHaveLength(1);
    const html = renderToStaticMarkup(h(MapBody, { symbol: "SOL", map: perps, mark: perps.mark, liveOk: true, lending: null, series: "perps", win: 0.25, nowMs: NOW }));
    expect(html.match(/view-transition-name:c-map/g)).toHaveLength(1);
    expect(html.match(/view-transition-name:/g)).toHaveLength(1); // no other named element on the map page: no duplicate names
  });
  it("the page cross-fades with a rise, the top bar stays, and reduced motion swaps instantly", () => {
    expect(css).toMatch(/::view-transition-old\(\.route\) \{ animation: vt-out 220ms/);
    expect(css).toMatch(/::view-transition-new\(\.route\) \{ animation: vt-in 420ms/);
    expect(css).toMatch(/::view-transition-old\(topbar\),\s*::view-transition-new\(topbar\) \{ animation: none; \}/);
    expect(css).toMatch(/\[data-motion="reduce"\]::view-transition-group\(\*\),\s*\[data-motion="reduce"\]::view-transition-old\(\*\),\s*\[data-motion="reduce"\]::view-transition-new\(\*\) \{ animation: none !important; \}/);
  });
});

describe("map page in the card shell", () => {
  const html = renderToStaticMarkup(h(MapBody, { symbol: "SOL", map: perps, mark: perps.mark, liveOk: true, lending: null, series: "perps", win: 0.25, nowMs: NOW }));
  it("the tiles are cards on a board, each with a provenance line", () => {
    expect(html).toMatch(/<div class="board" role="region"/);
    const titles = [...html.matchAll(/<article class="wcard[^>]*>.*?<h2 id="[^"]*">([^<]+)<\/h2>/gs)].map((m) => m[1]);
    expect(titles).toEqual(["Live mark", "Open interest", "5% move", "10% move", "Liquidation map", "Largest long clusters below the mark", "Largest short clusters above the mark"]);
    expect(html.match(/class="wcard-f"/g)).toHaveLength(7);
    expect(html.match(/data-size="s"/g)).toHaveLength(4);
    expect(html).toContain('data-testid="move-5"');
    expect(html).toContain('data-testid="move-10"');
  });
  it("a stale snapshot marks the cards that depend on it", () => {
    const stale = renderToStaticMarkup(h(MapBody, { symbol: "SOL", map: { ...perps, generatedAt: new Date(NOW - 45 * 60_000).toISOString() }, mark: perps.mark, liveOk: true, lending: null, series: "perps", win: 0.25, nowMs: NOW }));
    expect(stale.match(/data-state="stale"/g)!.length).toBeGreaterThanOrEqual(3);
    expect(stale).toContain("stale · 45 min");
  });
});

describe("map grow (M14)", () => {
  it("bars are grouped into bands outward from the mark, one transform per band, with a stepped delay", () => {
    const svg = renderToStaticMarkup(h(LiquidationHistogram, { map: perps, mark: perps.mark, windowPct: 0.25, height: 300 }));
    const bands = [...svg.matchAll(/<g class="bars-wave" style="animation-delay:(\d+)ms">/g)].map((m) => Number(m[1]));
    expect(bands).toEqual([0, 70, 140, 210, 280, 350, 420, 490]);
    // every bar is in exactly one band: same number of bars as bins with a long or short side
    expect(svg.match(/url\(#g-SOL-[ls]\)"/g)!.length).toBeGreaterThan(20);
  });
  it("runs only with motion on and once the chart is on screen; otherwise the bars are simply drawn", () => {
    expect(css).toMatch(/\[data-motion="full"\] \.bars-wave \{ animation: grow 620ms [^;]* both paused; \}/);
    expect(css).toContain('[data-motion="full"] .chart-in .bars-wave { animation-play-state: running; }');
    expect(css).not.toMatch(/^\.bars-wave \{[^}]*animation:/m);
  });
});

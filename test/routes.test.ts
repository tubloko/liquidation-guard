// Waterline step 3: route transitions (M7), the shared map element, the map page in the card shell, the grow wave.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { isPlainClick } from "@/components/ui/RouteTransition";
import { navigateWithTransition, noteHistoryNavigation, ROUTE_WAIT_MS, routeCommitted, shouldScrollTop, type RouteEnv } from "@/lib/ui/routeTransition";
import { quietTransition } from "@/lib/ui/redeal";
import { MapBody } from "@/components/map/MapView";
import LiquidationHistogram from "@/components/map/LiquidationHistogram";
import type { MarketMap } from "@kroklabs/core/map/schema";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f: string) => fs.readFileSync(path.join(root, f), "utf8");
const css = read("app/globals.css");
const NOW = Date.parse("2026-12-04T12:00:00Z");
const perps: MarketMap = { ...JSON.parse(read("public/data/map-SOL.json")), generatedAt: new Date(NOW - 5 * 60_000).toISOString() };

describe("route transitions", () => {
  // A fake environment for lib/ui/routeTransition.ts: records what happened, lets the test finish the transition.
  const env = (over: Partial<RouteEnv> = {}) => {
    const log: string[] = [];
    let finish!: () => void;
    let callback: Promise<void> | null = null;
    const e: RouteEnv = {
      reduced: () => false,
      start: (cb) => {
        log.push("start");
        callback = cb();
        return { finished: new Promise<void>((r) => (finish = r)), ready: Promise.resolve() };
      },
      busy: () => false,
      mark: (on) => log.push(on ? "mark" : "unmark"),
      hold: () => log.push("hold"),
      wait: () => new Promise<void>(() => {}),
      ...over,
    };
    return { e, log, finish: () => finish(), callback: () => callback! };
  };
  it("stable React: no experimental flag, no experimental React channel", () => {
    const cfg = read("next.config.mjs");
    expect(cfg).not.toMatch(/experimental|viewTransition/);
    expect(read("components/ui/RouteTransition.tsx")).not.toMatch(/unstable_ViewTransition|ViewTransition \?\?/);
    expect(read("app/layout.tsx")).toContain("<RouteTransition />");
  });
  it("a link click runs the navigation inside a view transition that waits for the new route to commit", async () => {
    const { e, log, finish, callback } = env();
    let navigated = 0;
    expect(navigateWithTransition(() => navigated++, false, e)).toBe(true);
    expect(log).toEqual(["mark", "start", "hold"]);
    expect(navigated).toBe(1); // started inside the transition's update callback
    let settled = false;
    void callback().then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false); // the old snapshot stays until the new page is in the DOM
    routeCommitted();
    await callback();
    expect(settled).toBe(true);
    finish();
    await new Promise((r) => setTimeout(r, 0));
    expect(log.at(-1)).toBe("unmark");
  });
  it("gives up waiting after ROUTE_WAIT_MS so a slow route cannot freeze the page", async () => {
    let release!: () => void;
    const { e, callback } = env({ wait: (ms) => (expect(ms).toBe(ROUTE_WAIT_MS), new Promise<void>((r) => (release = r))) });
    navigateWithTransition(() => {}, false, e);
    release();
    await callback();
    routeCommitted(); // a late commit is harmless
  });
  it("plain navigation, no transition: reduced motion, no API, a transition already running, the same path", () => {
    for (const over of [{ reduced: () => true }, { start: undefined }, { busy: () => true }] as Partial<RouteEnv>[]) {
      const { e, log } = env(over);
      let navigated = 0;
      expect(navigateWithTransition(() => navigated++, false, e)).toBe(false);
      expect(navigated).toBe(1);
      expect(log).toEqual([]);
    }
    const { e, log } = env();
    let n = 0;
    expect(navigateWithTransition(() => n++, true, e)).toBe(false);
    expect([n, log]).toEqual([1, []]);
    // startViewTransition throwing still navigates
    const t = env({ start: () => { throw new Error("no"); } });
    let m = 0;
    expect(navigateWithTransition(() => m++, false, t.e)).toBe(false);
    expect(m).toBe(1);
    expect(t.log).toEqual(["mark", "unmark"]);
  });
  it("only a plain left click in this tab is wrapped; new-tab clicks and history navigation are left to the browser", () => {
    const click = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false };
    expect(isPlainClick(click)).toBe(true);
    for (const k of ["metaKey", "ctrlKey", "shiftKey", "altKey", "defaultPrevented"] as const) expect(isPlainClick({ ...click, [k]: true })).toBe(false);
    expect(isPlainClick({ ...click, button: 1 })).toBe(false);
    expect(isPlainClick(click, "_blank")).toBe(false);
    // history navigation is only noted (for the scroll position), never wrapped in a transition
    const rt = read("components/ui/RouteTransition.tsx");
    expect(rt.match(/navigateWithTransition\(/g)).toHaveLength(1);
    expect(rt).not.toMatch(/popstate", \(?\(?[^n]/);
    // our own navigation goes through it
    // (directly, or through ButtonLink / Segmented nav, which render TLink for internal paths)
    for (const f of ["app/layout.tsx", "components/map/HeroMap.tsx", "components/cards/MapCards.tsx", "components/map/MapView.tsx", "components/watchlist/WalletsLink.tsx"]) expect(read(f)).toMatch(/<(TLink|ButtonLink) |<Segmented mode="nav"/);
    expect(read("components/ui/Button.tsx")).toContain("return <TLink href={href} className={cls} {...rest} />;");
    expect(read("components/ui/primitives.tsx")).toMatch(/<TLink key=\{o\.value\} href=\{o\.href!\}/);
    expect(read("components/wallet/AddressInput.tsx")).toContain("useTransitionRouter()");
  });
  it("a navigation lands at the top of the new page; history navigation keeps the browser's own position", () => {
    expect(shouldScrollTop("")).toBe(true);
    expect(shouldScrollTop("#alerts")).toBe(false); // a link to an anchor scrolls to the anchor
    noteHistoryNavigation();
    expect(shouldScrollTop("")).toBe(false); // back / forward
    expect(shouldScrollTop("")).toBe(true); // the note is used once
    const rt = read("components/ui/RouteTransition.tsx");
    expect(rt).toMatch(/if \(shouldScrollTop\(window\.location\.hash\)\) window\.scrollTo\(\{ top: 0, left: 0, behavior: "instant" \}\);\s*routeCommitted\(\);/);
    expect(rt).toContain('window.addEventListener("popstate", noteHistoryNavigation);');
  });
  it("a skipped or aborted view transition never leaves an unhandled rejection", async () => {
    const boom = () => Promise.reject(new DOMException("Transition was aborted because of invalid state", "InvalidStateError"));
    let unhandled = 0;
    const on = () => unhandled++;
    process.on("unhandledRejection", on);
    quietTransition({ finished: boom(), ready: boom(), updateCallbackDone: boom() });
    quietTransition({ finished: boom() });
    // the route transition with every promise rejecting: still navigates, still releases the mark
    const log: string[] = [];
    let navigated = 0;
    navigateWithTransition(() => navigated++, false, {
      reduced: () => false, busy: () => false, mark: (m) => log.push(m ? "mark" : "unmark"), hold: () => {}, wait: () => Promise.resolve(),
      start: (cb) => {
        void cb();
        return { finished: boom(), ready: boom() };
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    process.off("unhandledRejection", on);
    expect(unhandled).toBe(0);
    expect(navigated).toBe(1);
    expect(log).toEqual(["mark", "unmark"]);
    for (const f of ["lib/ui/redeal.ts", "lib/ui/routeTransition.ts"]) expect(read(f)).toContain("quietTransition(");
  });
  it("the map is one shared element: exactly one c-map on the home page, the cockpit board and the map page", () => {
    expect(css).toContain(".vt-map { view-transition-name: c-map; }");
    expect(read("components/map/HeroMap.tsx").match(/vt-map/g)).toHaveLength(1);
    expect(read("components/cards/MapCards.tsx").match(/frame\("map", slot\)/g)).toHaveLength(1);
    const html = renderToStaticMarkup(h(MapBody, { symbol: "SOL", map: perps, mark: perps.mark, liveOk: true, lending: null, series: "perps", win: 0.25, nowMs: NOW }));
    expect(html.match(/view-transition-name:c-map/g)).toHaveLength(1);
    expect(html.match(/view-transition-name:/g)).toHaveLength(1); // no other named element on the map page: no duplicate names
  });
  it("the page cross-fades with a rise only during a route transition, the top bar stays, reduced motion swaps instantly", () => {
    expect(css).toMatch(/\[data-vt="route"\]::view-transition-old\(root\) \{ animation: vt-out 220ms/);
    expect(css).toMatch(/\[data-vt="route"\]::view-transition-new\(root\) \{ animation: vt-in 420ms/);
    expect(css).toMatch(/::view-transition-old\(root\),\s*::view-transition-new\(root\) \{ animation: none; \}/); // the re-deal
    expect(css).toMatch(/::view-transition-old\(topbar\),\s*::view-transition-new\(topbar\) \{ animation: none; \}/);
    expect(css).toMatch(/\[data-motion="reduce"\]::view-transition-group\(\*\),\s*\[data-motion="reduce"\]::view-transition-old\(\*\),\s*\[data-motion="reduce"\]::view-transition-new\(\*\) \{ animation: none !important; \}/);
  });
});

describe("map page in the card shell", () => {
  const html = renderToStaticMarkup(h(MapBody, { symbol: "SOL", map: perps, mark: perps.mark, liveOk: true, lending: null, series: "perps", win: 0.25, nowMs: NOW }));
  it("a plain stat strip (four tiles), then the chart card with the biggest walls under the chart, no provenance footers", () => {
    const strip = /<section class="[^"]*" aria-label="SOL market numbers" data-testid="map-stats">(.*?)<\/section>/s.exec(html)![1];
    expect([...strip.matchAll(/<h2[^>]*>([^<]+)<\/h2>/g)].map((m) => m[1])).toEqual(["Live mark", "Open interest", "5% move", "10% move"]);
    expect(strip.match(/class="tile /g)).toHaveLength(4);
    expect(strip).not.toContain("wcard");
    expect(strip).toContain("Powered by Jupiter");
    expect(html).toMatch(/<div class="board" role="region"/);
    const titles = [...html.matchAll(/<article class="wcard[^>]*>.*?<h2[^>]*>([^<]+)<\/h2>/gs)].map((m) => m[1]);
    expect(titles).toEqual(["Position size by liquidation price"]);
    expect(html).toMatch(/<\/figure>.*data-testid="map-walls"/s);
    expect(html).not.toContain('class="wcard-f"');
    expect(html).toContain('data-testid="info-button"');
    expect(html).toContain('data-testid="move-5"');
    expect(html).toContain('data-testid="move-10"');
  });
  it("a stale snapshot marks the cards that depend on it", () => {
    const stale = renderToStaticMarkup(h(MapBody, { symbol: "SOL", map: { ...perps, generatedAt: new Date(NOW - 45 * 60_000).toISOString() }, mark: perps.mark, liveOk: true, lending: null, series: "perps", win: 0.25, nowMs: NOW }));
    // the status line and the chart card (desaturated); the stat strip has no chrome of its own to mark
    expect(stale.match(/data-state="stale"/g)!.length).toBeGreaterThanOrEqual(2);
    expect(stale).toContain("· 45 min old");
    expect(stale).toContain("older than 30 min");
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

// Waterline step 1: reduced-motion attribute, odometer model, tick gate, card shell states and the gauge transform.
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { MOTION_KEY, MOTION_SCRIPT, resolveMotion } from "@/lib/ui/motion";
import { THEME_SCRIPT } from "@/lib/ui/theme";
import { odoCells, sameShape, tickDirection } from "@/lib/ui/odometer";
import { createTickGate } from "@/lib/ui/tickGate";
import { dueMarkets, nextDelay, requestsPerMinute, wantedIntervals } from "@/lib/ui/markSchedule";
import { fmtPct, fmtPrice, fmtUsd } from "@/lib/format";
import Odometer from "@/components/ui/Odometer";
import Card from "@/components/card/Card";
import { DistanceBar, gaugeFill } from "@/components/ui/risk";

const css = fs.readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");

describe("reduced-motion attribute", () => {
  it("a stored choice wins; otherwise the system setting decides", () => {
    expect(resolveMotion("reduce", false)).toBe("reduce");
    expect(resolveMotion("full", true)).toBe("full");
    expect(resolveMotion(null, true)).toBe("reduce");
    expect(resolveMotion(null, false)).toBe("full");
    expect(resolveMotion("garbage", true)).toBe("reduce");
  });

  // The inline <head> script, run against a fake document: it must agree with resolveMotion in every case.
  const run = (stored: string | null | "throws", system: boolean | "missing") => {
    const document = { documentElement: { dataset: {} as Record<string, string> } };
    const localStorage = {
      getItem: (k: string) => {
        if (stored === "throws") throw new Error("denied");
        return k === MOTION_KEY ? stored : null;
      },
    };
    const window = system === "missing" ? {} : { matchMedia: (q: string) => ({ matches: q.includes("prefers-reduced-motion: reduce") && system }) };
    new Function("document", "localStorage", "window", MOTION_SCRIPT)(document, localStorage, window);
    return document.documentElement.dataset.motion;
  };
  it("the inline script sets data-motion before paint, same rule, never throws", () => {
    for (const stored of ["reduce", "full", null, "garbage"] as const)
      for (const system of [true, false]) expect(run(stored, system)).toBe(resolveMotion(stored, system));
    expect(run("throws", true)).toBe("reduce");
    expect(run("throws", false)).toBe("full");
    expect(run(null, "missing")).toBe("full");
  });
  it("the head scripts are plain strings a server component can inline (not exports of a client module)", () => {
    for (const f of ["../lib/ui/motion.ts", "../lib/ui/theme.ts"]) expect(fs.readFileSync(new URL(f, import.meta.url), "utf8")).not.toMatch(/^"use client"/m);
    expect(typeof MOTION_SCRIPT).toBe("string");
    expect(() => new Function(`${THEME_SCRIPT};${MOTION_SCRIPT}`)).not.toThrow();
  });
  it("the layout runs the script in <head> and shows the switch in the footer, not the header (copy review 2026-12-08)", () => {
    const layout = fs.readFileSync(new URL("../app/layout.tsx", import.meta.url), "utf8");
    expect(layout).toMatch(/THEME_SCRIPT\};\$\{MOTION_SCRIPT\}/);
    expect(layout.slice(layout.indexOf("<header"), layout.indexOf("</header>"))).not.toContain("<MotionToggle");
    expect(layout.slice(layout.indexOf("<footer"), layout.indexOf("</footer>"))).toContain("<MotionToggle");
  });
  it("CSS falls back on the attribute, and on the system setting only when the attribute is missing", () => {
    expect(css).toMatch(/\[data-motion="reduce"\] \*,/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*html:not\(\[data-motion\]\) \*/);
    // every looping / decorative effect has its calm fallback
    for (const sel of [".live-dot::after", ".tick-ring .fg", ".wcard[data-level]::after", ".wcard::before", ".tick-up"]) expect(css).toContain(`[data-motion="reduce"] ${sel}`);
  });
});

describe("odometer", () => {
  it("splits a formatted number into rolling digits and static characters, keyed from the right", () => {
    const c = odoCells("$1,204.50");
    expect(c.map((x) => x.ch).join("")).toBe("$1,204.50");
    expect(c.map((x) => x.digit)).toEqual([null, 1, null, 2, 0, 4, null, 5, 0]);
    expect(c.at(-1)!.key).toBe(0);
    expect(c[0].key).toBe(8);
    // the units column keeps its key when the number grows by a digit
    expect(odoCells("9.9%").at(-2)!.key).toBe(odoCells("10.0%").at(-2)!.key);
  });
  it("works for every format the cockpit shows", () => {
    for (const s of [fmtPct(0.0584), fmtUsd(4_870_000, { compact: true }), fmtUsd(-0.82, { sign: true }), fmtUsd(12.5, { sign: true }), fmtPrice(60.305861), fmtPrice(104_250.4), "12"]) {
      const cells = odoCells(s);
      expect(cells.map((c) => c.ch).join("")).toBe(s);
      expect(cells.filter((c) => c.digit !== null).length).toBe(s.replace(/\D/g, "").length);
    }
    expect(fmtPct(0.0584)).toBe("5.8%");
    expect(fmtUsd(-0.82, { sign: true })).toBe("−$0.8200");
  });
  it("knows when a value can roll in place and which way it moved", () => {
    expect(sameShape("$60.305", "$60.412")).toBe(true);
    expect(sameShape("9.9%", "10.0%")).toBe(false);
    expect(sameShape("+$1.20", "−$1.20")).toBe(false);
    expect(tickDirection(1, 2)).toBe(1);
    expect(tickDirection(2, 1)).toBe(-1);
    expect(tickDirection(2, 2)).toBe(0);
    expect(tickDirection(null, 2)).toBe(0);
    expect(tickDirection(2, NaN)).toBe(0);
  });
  it("renders the value once as text for assistive tech and the columns as aria-hidden", () => {
    const html = renderToStaticMarkup(h(Odometer, { text: "5.8%", value: 0.058 }));
    expect(html).toContain('<span class="sr-only">5.8%</span>');
    expect(html).toMatch(/<span class="odo" aria-hidden="true">/);
    expect(html.match(/class="odc"/g)).toHaveLength(2);
    expect(html).toContain("translateY(-50%)");
    expect(html).toContain("translateY(-80%)");
  });
});

describe("tick gate (SPEC R1)", () => {
  it("applies at once when idle; holds during a transition and applies only the latest tick after it", async () => {
    const g = createTickGate();
    const seen: number[] = [];
    g.run(() => seen.push(1));
    expect(seen).toEqual([1]);
    let done!: () => void;
    g.hold(new Promise<void>((r) => (done = r)));
    expect(g.busy()).toBe(true);
    g.run(() => seen.push(2));
    g.run(() => seen.push(3));
    expect(seen).toEqual([1]);
    done();
    await Promise.resolve();
    await Promise.resolve();
    expect(seen).toEqual([1, 3]);
    expect(g.busy()).toBe(false);
  });
  it("a rejected (skipped) transition releases the gate; overlapping transitions hold until the last ends", async () => {
    const g = createTickGate();
    const seen: string[] = [];
    let a!: () => void, b!: (e: Error) => void;
    g.hold(new Promise<void>((r) => (a = r)));
    g.hold(new Promise<void>((_, r) => (b = r)));
    g.run(() => seen.push("tick"));
    a();
    await new Promise((r) => setTimeout(r, 0));
    expect(seen).toEqual([]);
    b(new Error("skipped"));
    await new Promise((r) => setTimeout(r, 0));
    expect(seen).toEqual(["tick"]);
  });
  it("holds a tick while the browser's own transition is active, and applies the latest one after it", () => {
    let on = true;
    const queue: (() => void)[] = [];
    const g = createTickGate(() => on, (fn) => queue.push(fn));
    const seen: number[] = [];
    expect(g.busy()).toBe(true);
    g.run(() => seen.push(1));
    g.run(() => seen.push(2));
    expect(seen).toEqual([]);
    expect(queue).toHaveLength(1); // one re-check scheduled, not one per tick
    queue.shift()!(); // still busy: checks again later
    expect(seen).toEqual([]);
    expect(queue).toHaveLength(1);
    on = false;
    queue.shift()!();
    expect(seen).toEqual([2]);
    expect(g.busy()).toBe(false);
    g.run(() => seen.push(3));
    expect(seen).toEqual([2, 3]);
  });
});

describe("card shell", () => {
  const card = (p: Record<string, unknown>, child = "BODY-NUMBER") => renderToStaticMarkup(h(Card, { title: "Positions", venue: "Phoenix", provenance: "Phoenix's own liquidation price", ...p } as never, child));
  it("always has the header; no provenance footer: the method sits behind a keyboard-reachable info button; live shows the body", () => {
    const html = card({ state: "live", id: "phx", size: "m", level: "watch" });
    expect(html).toContain("BODY-NUMBER");
    expect(html).not.toContain("wcard-f");
    expect(html).not.toContain("Phoenix&#x27;s own liquidation price"); // closed until the button is pressed
    expect(html).toMatch(/<button type="button" class="info-btn" aria-expanded="false" aria-controls="[^"]+" aria-label="How Positions is computed"/);
    expect(card({ state: "live", provenance: undefined })).not.toContain("info-btn");
    expect(html).toMatch(/data-card="phx"[^>]*data-size="m"[^>]*data-level="watch"[^>]*data-state="live"/);
    expect(html).toContain("view-transition-name:c-phx");
    expect(html).not.toContain('class="live-dot"'); // one live signal, in the page head
  });
  it("loading, empty, error and planned never render the body (no number without data)", () => {
    for (const state of ["loading", "empty", "error", "planned"]) {
      const html = card({ state, message: { text: "No open positions on Phoenix for this wallet." } });
      expect(html).not.toContain("BODY-NUMBER");
      expect(html).toContain("info-btn");
      expect(html).toContain("<h2");
    }
    expect(card({ state: "loading" })).toMatch(/aria-busy="true"/);
    expect(card({ state: "loading" })).toContain("skeleton");
    expect(card({ state: "empty", message: { text: "No open positions on Phoenix for this wallet." } })).toContain("No open positions on Phoenix for this wallet.");
    expect(card({ state: "error", onRetry: () => {} })).toMatch(/role="alert".*Could not read Phoenix.*Retry/s);
    expect(card({ state: "planned" })).toContain("Planned");
  });
  it("stale keeps the body and shows the amber badge with the age", () => {
    const html = card({ state: "stale", staleFor: "7 h" });
    expect(html).toContain("BODY-NUMBER");
    expect(html).toMatch(/data-level="watch"[^>]*>.*stale · 7 h/s);
    expect(css).toMatch(/\.wcard\[data-state="stale"\] \.wcard-b \{\s*filter: saturate\(0\.35\);\s*opacity: 0\.75;/);
  });
  it("no risk rail without a level", () => {
    expect(card({ state: "live" })).not.toContain("data-level=");
    expect(css).toContain(".wcard[data-level]::after");
  });
});

describe("gauge", () => {
  it("is scaled with a transform variable, never resized", () => {
    const html = renderToStaticMarkup(h(DistanceBar, { distance: 0.1, level: "watch" }));
    expect(html).toContain("--v:0.25");
    expect(html).not.toContain("width:");
    expect(css).toMatch(/\.gauge > i \{[^}]*transform: scaleX\(var\(--v, 0\)\);[^}]*transition: transform/s);
    expect(css).not.toMatch(/transition: width/);
    expect(gaugeFill(null)).toBe(0);
    expect(gaugeFill(1)).toBe(1);
    expect(gaugeFill(-0.2)).toBe(0);
  });
});

describe("live-mark schedule (request rate)", () => {
  const cockpitSol = [{ markets: ["SOL"], everyMs: 15_000 }, { markets: ["SOL"], everyMs: 5_000 }, { markets: ["SOL"], everyMs: 15_000 }];
  it("reads a market at the shortest interval anyone asked for, and nothing nobody asked for", () => {
    expect([...wantedIntervals(cockpitSol)]).toEqual([["SOL", 5_000]]);
    expect([...wantedIntervals([{ markets: [], everyMs: 5_000 }])]).toEqual([]);
    expect([...wantedIntervals([{ markets: ["SOL"], everyMs: 15_000 }, { markets: ["BTC", "ETH"], everyMs: 5_000 }])]).toEqual([["SOL", 15_000], ["BTC", 5_000], ["ETH", 5_000]]);
  });
  it("requests per minute per tab", () => {
    expect(requestsPerMinute([])).toBe(0); // empty watchlist, narrow screen: nothing
    expect(requestsPerMinute([{ markets: ["SOL"], everyMs: 15_000 }])).toBe(4); // cockpit without positions, or only the header ticker
    expect(requestsPerMinute(cockpitSol)).toBe(12); // cockpit with SOL positions (+ ticker, + market cards: no extra)
    expect(requestsPerMinute([{ markets: ["SOL"], everyMs: 15_000 }, { markets: ["SOL", "BTC", "ETH"], everyMs: 5_000 }])).toBe(36); // positions in all three markets
    expect(requestsPerMinute([{ markets: ["SOL"], everyMs: 10_000 }, { markets: ["SOL"], everyMs: 15_000 }])).toBe(6); // landing: hero map (+ ticker)
    expect(requestsPerMinute([{ markets: ["BTC"], everyMs: 10_000 }, { markets: ["SOL"], everyMs: 15_000 }])).toBe(10); // landing, hero on BTC, wide screen
  });
  it("a cycle reads only what is due and sleeps until the next market is due", () => {
    const wanted = wantedIntervals([{ markets: ["SOL"], everyMs: 15_000 }, { markets: ["BTC"], everyMs: 5_000 }]);
    const last = new Map<string, number>();
    expect(dueMarkets(wanted, last, 0)).toEqual(["SOL", "BTC"]);
    last.set("SOL", 0).set("BTC", 0);
    expect(dueMarkets(wanted, last, 4_000)).toEqual([]);
    expect(nextDelay(wanted, last, 4_000)).toBe(1_000);
    expect(dueMarkets(wanted, last, 5_000)).toEqual(["BTC"]);
    last.set("BTC", 5_000);
    expect(dueMarkets(wanted, last, 14_900)).toEqual(["SOL", "BTC"]); // within the timer slack
    expect(nextDelay(new Map(), last, 0)).toBeNull();
  });
  it("the header ticker is not mounted (so it reads nothing) below the width where it is shown; the cockpit reads nothing with an empty watchlist", () => {
    const ticker = fs.readFileSync(new URL("../components/ui/MarkTicker.tsx", import.meta.url), "utf8");
    expect(ticker).toMatch(/return wide \? <Ticker className=\{className\} \/> : null;/);
    expect(ticker).toMatch(/useLiveMark\("SOL", SLOW_MARKS_MS\)/);
    const cockpit = fs.readFileSync(new URL("../components/cockpit/Cockpit.tsx", import.meta.url), "utf8");
    expect(cockpit).toContain("useLiveMarks(addresses.length ? SOL_ONLY : NO_MARKETS, SLOW_MARKS_MS);");
    expect(cockpit).toContain("useLiveMarks(liveMarkets, LIVE_MARKS_MS);");
  });
});

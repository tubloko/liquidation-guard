// Waterline step 4: the landing story's numbers are swept() over the same snapshot; phone presets; landing wiring.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EXAMPLE_LIQ_MOVE, STORY_MAX_MOVE, STORY_STATIC_MOVE, storyBins, storyFacts, storyFrame, storyMove, storyStep, swept } from "@/lib/story/sweep";
import { liquidatedWithin, sumInRange } from "@kroklabs/core/map/queries";
import type { MarketMap } from "@kroklabs/core/map/schema";
import { CARD_IDS, PHONE_CARDS, phoneSplit, presetLayout, PRESET_IDS, PRESETS } from "@/lib/layout/presets";
import { fmtMove } from "@/components/home/SweepStory";
import Board from "@/components/board/Board";
import { BoardProvider, type BoardData } from "@/components/board/context";
import { totals } from "@/lib/multi/merge";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f: string) => fs.readFileSync(path.join(root, f), "utf8");
const map: MarketMap = JSON.parse(read("public/data/map-SOL.json"));
const mark = map.mark;
/** The definition, written out independently of lib/story/sweep.ts: longs whose bucket midpoint is in [to, from]. */
const longsBetween = (to: number, from: number) => {
  let usd = 0, n = 0;
  for (const b of map.buckets) {
    const mid = map.start + (b[0] + 0.5) * map.step;
    if (mid >= to && mid <= from) {
      usd += b[1];
      n += b[2];
    }
  }
  return { usd, n };
};

describe("swept()", () => {
  it("sums the longs between the mark and a lower price, the shorts for a higher one (bundled SOL snapshot)", () => {
    for (const m of [-0.01, -0.05, -0.1, -0.15, -0.22]) {
      const s = swept(map, mark, mark * (1 + m));
      expect(s).toEqual(longsBetween(mark * (1 + m), mark));
      expect(s).toEqual(sumInRange(map, mark * (1 + m), mark).long); // the rule the map tiles use
    }
    expect(swept(map, mark, mark * 1.1)).toEqual(liquidatedWithin(map, mark, 0.1).short);
    expect(swept(map, mark, mark * 0.9)).toEqual(liquidatedWithin(map, mark, 0.1).long);
    expect(swept(map, mark, mark)).toEqual(sumInRange(map, mark, mark).long);
    // a real book: something is liquidated by a 10% fall, and more by a 22% fall
    expect(swept(map, mark, mark * 0.9).usd).toBeGreaterThan(0);
    expect(swept(map, mark, mark * 0.78).usd).toBeGreaterThan(swept(map, mark, mark * 0.9).usd);
  });
});

describe("the Sweep story", () => {
  it("every frame's counters are swept() from the mark to that frame's price, on the same snapshot", () => {
    for (let i = 0; i <= 200; i++) {
      const p = i / 200;
      const f = storyFrame(map, mark, p);
      expect(f.move).toBe(storyMove(p));
      expect(f.price).toBe(mark * (1 + f.move));
      expect(f.swept).toEqual(swept(map, mark, f.price));
      expect(f.swept).toEqual(longsBetween(f.price, mark));
      expect(f.step).toBe(storyStep(p));
    }
  });
  it("the price only falls, from the mark to -22%, and the liquidated total never goes down", () => {
    expect(storyMove(0)).toBe(0);
    expect(storyMove(0.12)).toBe(0);
    expect(storyMove(0.82)).toBeCloseTo(STORY_MAX_MOVE, 10);
    expect(storyMove(1)).toBeCloseTo(STORY_MAX_MOVE, 10);
    expect(storyFrame(map, mark, 0).swept).toEqual(swept(map, mark, mark));
    let prev = -1, prevMove = 0;
    for (let i = 0; i <= 100; i++) {
      const f = storyFrame(map, mark, i / 100);
      expect(f.move).toBeLessThanOrEqual(prevMove);
      expect(f.swept.usd).toBeGreaterThanOrEqual(prev);
      prev = f.swept.usd;
      prevMove = f.move;
    }
  });
  it("captions hand over at 16%, 50% and 78%; the example marker appears with the last one", () => {
    expect([0, 0.159, 0.16, 0.499, 0.5, 0.779, 0.78, 1].map(storyStep)).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
    expect(storyFrame(map, mark, 0.7).showExample).toBe(false);
    expect(storyFrame(map, mark, 0.9).showExample).toBe(true);
  });
  it("the fixed captions: the -10% cascade and what goes before the example long are swept() too", () => {
    const f = storyFacts(map, mark);
    expect(f.positions).toBe(map.totals.long.n + map.totals.short.n);
    expect(f.tenPercent).toEqual(swept(map, mark, mark * 0.9));
    expect(f.tenPercent).toEqual(liquidatedWithin(map, mark, 0.1).long);
    expect(f.exampleLiq).toBe(mark * (1 + EXAMPLE_LIQ_MOVE));
    expect(f.beforeExample).toEqual(swept(map, mark, mark * 0.85));
  });
  it("reduced motion: one static frame at -10%, every caption shown, the marker drawn", () => {
    const f = storyFrame(map, mark, 0.3, true);
    expect(f.move).toBe(STORY_STATIC_MOVE);
    expect(f.swept).toEqual(swept(map, mark, mark * 0.9));
    expect(f.showExample).toBe(true);
    const css = read("app/globals.css");
    // keyed off the attribute the head script sets before paint: no 380vh -> auto jump at hydration
    expect(css).toContain('[data-motion="reduce"] .story { height: auto; }');
    expect(css).toMatch(/\[data-motion="reduce"\] \.story \.cap \{\s*position: static;\s*opacity: 1;/);
    expect(css).not.toContain("data-static");
    const story = read("components/home/SweepStory.tsx");
    expect(story).not.toContain("data-static");
    expect(story).toContain('if (!reduce) window.addEventListener("scroll", onScroll, { passive: true });');
    expect(story).toMatch(/className=\{`cap \$\{reduce \|\| i === step \? "on" : ""\}`\}/);
  });
  it("the chart's bins keep the sums of the window; the move is written with a real minus sign", () => {
    const bins = storyBins(map, mark, 0.25, 120);
    expect(bins).toHaveLength(120);
    const lo = mark * 0.75, hi = mark * 1.25;
    let long = 0, short = 0;
    for (const b of map.buckets) {
      const mid = map.start + (b[0] + 0.5) * map.step;
      if (mid >= lo && mid < hi) {
        long += b[1];
        short += b[3];
      }
    }
    expect(bins.reduce((s, b) => s + b.long, 0)).toBeCloseTo(long, 4);
    expect(bins.reduce((s, b) => s + b.short, 0)).toBeCloseTo(short, 4);
    expect(fmtMove(-0.1)).toBe("−10.0%");
    expect(fmtMove(-0.2204)).toBe("−22.0%");
  });
});

describe("the story for everyone", () => {
  const story = read("components/home/SweepStory.tsx");
  const css = read("app/globals.css");
  it("screen readers get all four captions with their numbers, always; the scrolling ones are hidden from them", () => {
    expect(story).toMatch(/\{!reduce && \(\s*<div className="sr-only" data-testid="story-sr">\s*\{caps\.map\(\(c\) => \(/);
    expect(story).toContain('<div className="caps" aria-hidden={!reduce || undefined}>');
    // the numbers in the captions are the tested facts
    expect(story).toContain("facts.tenPercent.usd");
    expect(story).toContain("facts.beforeExample.usd");
    expect(story).toContain("facts.positions");
  });
  it("the counters are a fixed three-column grid with tabular numerals that scale with the scene: nothing reflows", () => {
    expect(css).toMatch(/\.counter \{\s*display: grid;\s*grid-template-columns: minmax\(0, 7fr\) minmax\(0, 6fr\) minmax\(0, 7fr\);/);
    expect(css).toMatch(/\.counter \.n \{[^}]*font-size: clamp\(1\.2rem, 7cqw, 4\.2rem\);[^}]*white-space: nowrap;[^}]*font-variant-numeric: tabular-nums;/s);
    expect(css).toMatch(/\.scene \{[^}]*container-type: inline-size;/s);
    expect(css).toMatch(/\.counter \.sub \{[^}]*height: 18px;/s);
    expect(css).not.toMatch(/\.counter \{[^}]*flex-wrap/s);
    // the widest values fit the reserved 7 : 6 : 7 character columns
    for (const v of [fmtMove(-0.22), "−22.0%"]) expect([...v].length).toBeLessThanOrEqual(6);
    expect([..."$13.22M"].length).toBeLessThanOrEqual(7);
    expect([..."$59.531"].length).toBeLessThanOrEqual(7);
  });
  it("caption 04's button puts the cursor in the address field", () => {
    expect(story).toMatch(/const toAddress = \(\) => \{\s*const el = document\.getElementById\("addr"\);[^]*el\.focus\(\{ preventScroll: true \}\);/);
    expect(story).toContain("onClick={toAddress}");
    expect(read("components/wallet/AddressInput.tsx")).toContain('id="addr"');
  });
  it("SOL stays subscribed while the landing is mounted, so the story's mark does not go stale", () => {
    expect(read("components/home/Landing.tsx")).toContain("useLiveMarks(SOL_ONLY, SLOW_MARKS_MS);");
  });
});

describe("landing wiring", () => {
  it("the serif is loaded by the landing route only, through next/font (no font origin, CSP unchanged)", () => {
    expect(read("app/page.tsx")).toMatch(/import \{ Instrument_Serif \} from "next\/font\/google";/);
    expect(read("app/layout.tsx")).not.toContain("Instrument_Serif");
    const css = read("app/globals.css");
    expect(css).toMatch(/\.landing \.display \{\s*font-family: var\(--font-display-loaded\)/);
    expect(css.match(/--font-display-loaded/g)!.length).toBe(2); // headlines and role names, both under .landing / .role
  });
  it("one SOL snapshot poll feeds the hero map and the story", () => {
    const landing = read("components/home/Landing.tsx");
    expect(landing.match(/usePolling\(/g)).toHaveLength(1);
    expect(landing).toContain("<HeroMap sol={sol} />");
    expect(landing).toContain("<SweepStory map={sol.data ?? null} mark={mark} />");
    expect(read("components/home/SweepStory.tsx")).not.toMatch(/usePolling|fetch\(/);
  });
  it("the old design preview is gone; the gated board story stays", () => {
    for (const f of ["app/design/page.tsx", "components/design/MultiWalletPreview.tsx"]) expect(fs.existsSync(path.join(root, f))).toBe(false);
    expect(read("app/design/board/page.tsx")).toContain('process.env.DESIGN_PREVIEW !== "1"');
  });
});

describe("phone presets (SPEC R8)", () => {
  it("each preset starts with fewer cards on a phone, in board order, and the rest stay reachable", () => {
    for (const p of PRESET_IDS) {
      const full = presetLayout(p);
      const { visible, more } = phoneSplit(full, p);
      expect(visible.order).toEqual(full.order.filter((id) => PHONE_CARDS[p].includes(id)));
      expect(visible.order.length).toBeLessThan(full.order.length);
      // The Hyperliquid card is dealt only with an EVM wallet on screen and the Solana venues' cards only with a Solana
      // wallet (components/cockpit/Cockpit.tsx `applies`), so a phone shows at most 8 for either kind of wallet.
      const SOL_CARDS = ["whatif", "jup", "phx", "gmt", "borrow", "collateral"];
      expect(visible.order.filter((id) => id !== "hl").length).toBeLessThanOrEqual(8);
      expect(visible.order.filter((id) => !SOL_CARDS.includes(id)).length).toBeLessThanOrEqual(8);
      expect([...visible.order, ...more].sort()).toEqual([...full.order].sort());
      expect(PHONE_CARDS[p].every((id) => PRESETS[p].order.includes(id))).toBe(true);
      expect(visible.order[0]).toBe("closest");
      // alerts and the wallet controls are never hidden away
      expect(visible.order).toContain("alerts");
      expect(visible.order).toContain("wallets");
    }
    const { visible, more } = phoneSplit(presetLayout("perps"), "perps", new Set(["map"]));
    expect(visible.order).toContain("map");
    expect(more).not.toContain("map");
    expect(phoneSplit(presetLayout("all"), "all", new Set(CARD_IDS)).more).toEqual([]);
  });
  it("the board lists the remaining cards under itself", () => {
    const t = totals([]);
    const data = { only: null, addresses: [], tags: {}, summaries: {}, rows: [], totals: t, loadingFirst: true, venues: { jupiter: { state: "loading" }, phoenix: { state: "loading" }, gmtrade: { state: "loading" }, hyperliquid: { state: "loading" } }, whatIf: [], whatIfTags: {}, maps: {}, marks: {}, incomplete: null, connected: false, alertsFor: null, openAlerts: () => {}, waitlistEnabled: false, select: () => {}, addCollateral: () => {}, canAdd: () => false, retry: () => {}, retryAll: () => {}, focusCard: () => {}, lending: { rows: [], state: { card: { state: "loading" }, failed: {}, problem: null, total: 0, pending: 0, pendingNote: null }, loading: true, depositOnly: 0, calls: { gma: 0, gpa: 0, tok: 0, wallets: 0 }, retryAll: () => {} } } as unknown as BoardData;
    const { visible, more } = phoneSplit(presetLayout("perps"), "perps");
    const html = renderToStaticMarkup(h(BoardProvider, { value: data }, h(Board, { layout: visible, more })));
    expect(html.match(/<article class="wcard/g)).toHaveLength(9); // perps on a phone, unfiltered: 8 cards + Hyperliquid (the cockpit keeps only the cards that apply to the wallets on screen)
    expect(html).toMatch(/aria-label="More cards"/);
    expect([...html.matchAll(/data-more="(\w+)"/g)].map((m) => m[1])).toEqual(["map", "move", "trust"]);
    expect(html).toContain("Show all");
    expect(renderToStaticMarkup(h(BoardProvider, { value: data }, h(Board, { layout: presetLayout("perps") })))).not.toContain("More cards");
  });
});

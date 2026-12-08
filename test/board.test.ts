// Waterline step 2: presets, the layout store (tolerant reads), the card registry, venue card states and the board.
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { CARD_IDS, CARD_SIZES, DEFAULT_PRESET, defaultSize, isCardId, presetLayout, PRESET_IDS, PRESETS, sizeOf, type BoardLayout } from "@/lib/layout/presets";
import { EMPTY_LAYOUT, hiddenCards, LAYOUT_KEY, parseLayout, resetLayout, resolveLayout, serializeLayout, withLayout, withPreset } from "@/lib/layout/store";
import { venueCard } from "@/lib/multi/venueState";
import { totals, type CockpitRow } from "@/lib/multi/merge";
import { REGISTRY } from "@/components/card/registry";
import { CARD_META } from "@/components/card/meta";
import Board from "@/components/board/Board";
import PresetSwitch from "@/components/board/PresetSwitch";
import { BoardProvider, type BoardData } from "@/components/board/context";
import { REDEAL_TECHNIQUE } from "@/lib/ui/redeal";
import { syntheticKey } from "./synthetic";

describe("presets", () => {
  it("are the three roles, in the spec's card order", () => {
    expect([...PRESET_IDS]).toEqual(["perps", "borrower", "all"]);
    expect(PRESETS.perps.label).toBe("Perps trader");
    expect(PRESETS.borrower.label).toBe("Borrower");
    expect(PRESETS.all.label).toBe("Everything");
    expect(PRESETS.perps.order).toEqual(["closest", "summary", "whatif", "jup", "phx", "map", "move5", "move10", "alerts", "collateral", "trust", "wallets"]);
    expect(PRESETS.borrower.order).toEqual(["closest", "lendlvl", "borrow", "move5", "move10", "alerts", "map", "wallets", "pro", "trust"]);
    expect(PRESETS.borrower.sizes).toEqual({ borrow: "l", pro: "s" });
    expect(DEFAULT_PRESET).toBe("perps");
  });
  it("list only known cards, once each, with allowed size overrides; Everything has every card", () => {
    for (const p of PRESET_IDS) {
      const { order, sizes } = PRESETS[p];
      expect(order.every(isCardId)).toBe(true);
      expect(new Set(order).size).toBe(order.length);
      for (const [id, s] of Object.entries(sizes)) expect(CARD_SIZES[id as keyof typeof CARD_SIZES]).toContain(s);
    }
    expect([...PRESETS.all.order].sort()).toEqual([...CARD_IDS].sort());
    // every card is reachable from some preset
    expect(CARD_IDS.filter((id) => !PRESET_IDS.some((p) => PRESETS[p].order.includes(id)))).toEqual([]);
  });
  it("presetLayout returns a copy; sizes fall back to the card's default", () => {
    const l = presetLayout("borrower");
    l.order.pop();
    expect(PRESETS.borrower.order).toHaveLength(10);
    expect(sizeOf(presetLayout("borrower"), "borrow")).toBe("l");
    expect(sizeOf(presetLayout("perps"), "closest")).toBe(defaultSize("closest"));
    expect(defaultSize("whatif")).toBe("l");
    expect(defaultSize("move5")).toBe("s");
  });
});

describe("layout store", () => {
  it("uses the key and shape from the spec", () => {
    expect(LAYOUT_KEY).toBe("lg:layout:v1");
    const s = withLayout(withPreset(EMPTY_LAYOUT, "borrower"), "borrower", { order: ["closest", "map"], sizes: { map: "l" } });
    expect(JSON.parse(serializeLayout(s))).toEqual({ preset: "borrower", layouts: { borrower: { order: ["closest", "map"], sizes: { map: "l" } } } });
    expect(parseLayout(serializeLayout(s))).toEqual(s);
  });
  it("nothing stored, or garbage, is the default preset with no customised layouts", () => {
    for (const raw of [null, "", "not json", "[]", "42", "null", JSON.stringify({ preset: "trader" }), JSON.stringify({ preset: 7, layouts: "x" })]) {
      const s = parseLayout(raw);
      expect(s.preset).toBe("perps");
      expect(s.layouts).toEqual({});
      expect(s.chosen).toBe(false);
      expect(resolveLayout(s)).toEqual(presetLayout("perps"));
    }
  });
  it("ignores unknown card ids, duplicates and sizes a card does not allow", () => {
    const raw = JSON.stringify({
      preset: "perps",
      layouts: {
        perps: { order: ["summary", "nft-gallery", "closest", "summary", 5, null, "__proto__", "map"], sizes: { map: "l", closest: "s", summary: "xl", "nft-gallery": "m", move5: 3 } },
        borrower: { order: "closest" },
        yolo: { order: ["closest"], sizes: {} },
      },
    });
    const s = parseLayout(raw);
    expect(s.chosen).toBe(true);
    expect(s.layouts.perps).toEqual({ order: ["summary", "closest", "map"], sizes: { map: "l" } });
    expect(s.layouts.borrower).toBeUndefined(); // malformed layout: that preset falls back to its default
    expect(Object.keys(s.layouts)).toEqual(["perps"]);
    const l = resolveLayout(s);
    expect(l.order).toEqual(["summary", "closest", "map"]);
    expect(sizeOf(l, "closest")).toBe("m"); // "s" is not allowed for this card
    expect(resolveLayout(s, "borrower")).toEqual(presetLayout("borrower"));
  });
  it("every id that reaches the board has a registered component (an unknown id cannot crash it)", () => {
    const s = parseLayout(JSON.stringify({ preset: "all", layouts: { all: { order: ["ghost", "trust", "toString", "constructor"], sizes: {} } } }));
    const l = resolveLayout(s);
    expect(l.order).toEqual(["trust"]);
    for (const id of l.order) expect(REGISTRY[id].Component).toBeTypeOf("function");
  });
  it("cards new in a release are hidden in a stored layout, not lost", () => {
    const l: BoardLayout = { order: ["closest", "summary"], sizes: {} };
    expect(hiddenCards(l)).toEqual(CARD_IDS.filter((id) => id !== "closest" && id !== "summary"));
    expect(hiddenCards(presetLayout("all"))).toEqual([]);
  });
  it("switching a preset keeps every customised layout; reset drops only that preset's", () => {
    let s = withLayout(EMPTY_LAYOUT, "perps", { order: ["map"], sizes: {} });
    s = withPreset(s, "borrower");
    expect(s.preset).toBe("borrower");
    expect(resolveLayout(s)).toEqual(presetLayout("borrower"));
    s = withPreset(s, "perps");
    expect(resolveLayout(s).order).toEqual(["map"]);
    expect(withPreset(s, "perps")).toBe(s); // no change, no write
    expect(resolveLayout(resetLayout(s, "perps"))).toEqual(presetLayout("perps"));
    expect(resetLayout(s, "all")).toBe(s);
    // withLayout validates like a read
    expect(withLayout(s, "all", { order: ["trust", "bogus" as never], sizes: { trust: "l" as never } }).layouts.all).toEqual({ order: ["trust"], sizes: {} });
  });
});

describe("card registry", () => {
  it("has a component, a title, a venue tag, a provenance line and sizes for every card id", () => {
    expect(Object.keys(REGISTRY).sort()).toEqual([...CARD_IDS].sort());
    for (const id of CARD_IDS) {
      const c = REGISTRY[id];
      expect(c.Component).toBeTypeOf("function");
      expect(c.title.length).toBeGreaterThan(2);
      expect(c.venue.length).toBeGreaterThan(1);
      expect(c.provenance.length).toBeGreaterThan(8);
      expect(c.sizes).toBe(CARD_SIZES[id]);
      expect(c.sizes.length).toBeGreaterThan(0);
    }
    expect(CARD_META.jup.venue).toBe("Jupiter Perps");
    expect(CARD_META.phx.venue).toBe("Phoenix");
  });
});

describe("venue card state", () => {
  const now = 1_000_000;
  it("fails closed: loading until read, error only when every read failed, stale with the age of old data", () => {
    expect(venueCard([], now)).toEqual({ state: "loading" });
    expect(venueCard([{}], now)).toEqual({ state: "loading" });
    expect(venueCard([{ inflight: true, error: "HTTP 500" }], now)).toEqual({ state: "loading" });
    expect(venueCard([{ error: "HTTP 500" }, { queued: true }], now)).toEqual({ state: "loading" });
    expect(venueCard([{ error: "HTTP 500" }, { error: "timeout" }], now)).toEqual({ state: "error", error: "HTTP 500" });
    expect(venueCard([{ data: {}, at: now - 5_000 }], now)).toEqual({ state: "ready" });
    // a fresh failure is not stale yet (loader.venueStale: older than 60 s)
    expect(venueCard([{ data: {}, at: now - 30_000, error: "HTTP 429" }], now)).toEqual({ state: "ready" });
    expect(venueCard([{ data: {}, at: now - 5_000 }, { data: {}, at: now - 7 * 3_600_000, error: "HTTP 429" }], now)).toEqual({ state: "stale", ageMs: 7 * 3_600_000, error: "HTTP 429" });
  });
});

// ---- the board rendered on the server with synthetic rows ---------------------------------------------------------
const OWNER = syntheticKey("jupiter/wallet-04");
const row = (i: number, venue: "jupiter" | "phoenix", distance: number): CockpitRow => ({
  id: `${OWNER}|t:${i}`, venueId: `t:${i}`, owner: OWNER, venue, market: "SOL", side: "long", sizeUsd: 1000 * (i + 1), collateralUsd: venue === "jupiter" ? 200 : null,
  entryPrice: 61, markPrice: 60, pnlUsd: -10 * (i + 1), liquidationPrice: 60 * (1 - distance), distance, state: distance < 0.1 ? "risk" : "safe",
  burnPerHourUsd: 0.01, burnMethod: "measured", notes: [], account: venue === "jupiter" ? "SOL" : "cross", ahead: null,
});
function data(rows: CockpitRow[], over: Partial<BoardData> = {}): BoardData {
  const t = totals(rows);
  return {
    only: OWNER, addresses: [OWNER], tags: { [OWNER]: { address: OWNER, color: "#8fb0ff", access: "watch" } },
    summaries: { [OWNER]: { load: "ready", positions: rows.length, closest: t.closest?.distance ?? null } },
    rows, totals: t, closestLevel: t.closest ? (t.closest.distance! < 0.05 ? "danger" : t.closest.distance! < 0.1 ? "watch" : "safe") : undefined,
    loadingFirst: false, venues: { jupiter: { state: "ready" }, phoenix: { state: "ready" } }, whatIf: [], whatIfTags: {}, maps: {}, marks: { SOL: 60 },
    alertItems: [], alertScope: "any position", waitlistEnabled: false, select: () => {}, addCollateral: () => {}, canAdd: () => false, retry: () => {}, retryAll: () => {}, focusCard: () => {},
    ...over,
  };
}
const render = (layout: BoardLayout, d: BoardData) => renderToStaticMarkup(h(BoardProvider, { value: d }, h(Board, { layout })));
const cardsIn = (html: string) => [...html.matchAll(/<article class="wcard[^"]*" data-card="([\w-]+)" data-size="([sml])"/g)].map((m) => `${m[1]}:${m[2]}`);
const card = (html: string, id: string) => html.slice(html.indexOf(`data-card="${id}"`), html.indexOf("</article>", html.indexOf(`data-card="${id}"`)));

describe("board", () => {
  const rows = [row(0, "jupiter", 0.058), row(1, "jupiter", 0.21), row(2, "phoenix", 0.33)];
  it("deals each preset: its cards, in order, at their sizes, each with a view-transition name", () => {
    for (const p of PRESET_IDS) {
      const html = render(presetLayout(p), data(rows));
      expect(cardsIn(html)).toEqual(PRESETS[p].order.map((id) => `${id}:${sizeOf(presetLayout(p), id)}`));
      for (const id of PRESETS[p].order) expect(html).toContain(`view-transition-name:c-${id}`);
    }
    expect(cardsIn(render(presetLayout("borrower"), data(rows)))).toContain("borrow:l");
  });
  it("splits the totals into Closest and Summary and the positions per venue", () => {
    const html = render(presetLayout("perps"), data(rows));
    expect(card(html, "closest")).toMatch(/data-level="watch"/);
    expect(card(html, "closest")).toContain('<span class="sr-only">5.8%</span>');
    expect(card(html, "closest")).toContain("liquidates at");
    expect(card(html, "summary")).toMatch(/data-testid="total-positions" data-value="3"/);
    expect(card(html, "jup").match(/<tr data-state=/g)).toHaveLength(2);
    expect(card(html, "phx").match(/<tr data-state=/g)).toHaveLength(1);
    expect(card(html, "jup")).toContain("Jupiter Perps");
  });
  it("per-wallet lending positions are shown as planned, with no rows and no numbers", () => {
    const c = card(render(presetLayout("borrower"), data(rows)), "borrow");
    expect(c).toMatch(/data-state="planned"/);
    expect(c).toContain("Planned");
    expect(c).not.toMatch(/<table|\$\d/);
  });
  it("card states: loading shows no number; an unreadable venue is an error, not an empty list", () => {
    const loading = render(presetLayout("perps"), data([], { loadingFirst: true, venues: { jupiter: { state: "loading" }, phoenix: { state: "loading" } } }));
    for (const id of ["closest", "summary", "whatif", "jup", "phx"]) expect(card(loading, id)).toMatch(/data-state="loading"/);
    expect(card(loading, "closest")).not.toMatch(/liquidates at|data-odo|class="big/);
    const failed = render(presetLayout("perps"), data(rows.slice(0, 2), { venues: { jupiter: { state: "ready" }, phoenix: { state: "error", error: "HTTP 503" } } }));
    expect(card(failed, "phx")).toMatch(/data-state="error"/);
    expect(card(failed, "phx")).toContain("Could not read Phoenix");
    expect(card(failed, "phx")).not.toContain("No open positions");
    const empty = render(presetLayout("perps"), data(rows.slice(0, 2)));
    expect(card(empty, "phx")).toMatch(/data-state="empty"/);
    expect(card(empty, "phx")).toContain("No open positions on Phoenix for this wallet.");
    const stale = render(presetLayout("perps"), data(rows, { venues: { jupiter: { state: "stale", ageMs: 7 * 3_600_000, error: "x" }, phoenix: { state: "ready" } } }));
    expect(card(stale, "jup")).toMatch(/data-state="stale"/);
    expect(card(stale, "jup")).toContain("stale · 7.0 h");
  });
  it("fail closed: with an unknown row the headline is never Safe", () => {
    const unknown = { ...row(3, "phoenix", 0.3), state: "unknown" as const };
    const d = data([row(0, "jupiter", 0.3), unknown], { closestLevel: "unknown" });
    const c = card(render(presetLayout("perps"), d), "closest");
    expect(c).toMatch(/data-level="unknown"/);
    expect(c).toContain("1 unknown");
    expect(c).not.toContain(">Safe<");
  });
  it("the preset switch marks the current role", () => {
    const html = renderToStaticMarkup(h(PresetSwitch, { preset: "borrower", onChange: () => {} }));
    expect(html).toMatch(/aria-pressed="true"[^>]*data-preset="borrower"/);
    expect(html.match(/aria-pressed="false"/g)).toHaveLength(2);
    expect(html).toContain("Perps trader");
    expect(html).toContain("Everything");
  });
});

describe("re-deal", () => {
  const css = fs.readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  it("has a recorded technique and the measurement behind it", () => {
    expect(["vt", "flip"]).toContain(REDEAL_TECHNIQUE);
    const doc = fs.readFileSync(new URL("../docs/design/2026-12-08-redesign/MEASUREMENTS.md", import.meta.url), "utf8");
    expect(doc).toMatch(/4× CPU/);
    expect(doc).toContain(`Kept: \`${REDEAL_TECHNIQUE}\``);
  });
  it("the board grid is 12 / 6 / 2 columns and view-transition groups run 460 ms", () => {
    expect(css).toMatch(/\.board \{[^}]*repeat\(12, minmax\(0, 1fr\)\)/s);
    expect(css).toMatch(/@media \(max-width: 1000px\) \{\s*\.board \{ grid-template-columns: repeat\(6,/);
    expect(css).toMatch(/@media \(max-width: 640px\) \{\s*\.board \{\s*grid-template-columns: repeat\(2,/);
    expect(css).toMatch(/::view-transition-group\(\*\) \{\s*animation-duration: 460ms;/);
  });
  it("the positions table stacks on the card's width (container query), not the viewport", () => {
    expect(css).toMatch(/@container \(max-width: 640px\) \{\s*\.pos thead \{ display: none; \}/);
    const table = fs.readFileSync(new URL("../components/cockpit/PositionsTable.tsx", import.meta.url), "utf8");
    expect(table).not.toMatch(/lg:hidden|lg:block/);
  });
});

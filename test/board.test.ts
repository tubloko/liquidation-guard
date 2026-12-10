// Waterline step 2: presets, the layout store (tolerant reads), the card registry, venue card states and the board.
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { CARD_IDS, CARD_SIZES, DEFAULT_PRESET, defaultSize, isCardId, presetLayout, PRESET_IDS, PRESETS, sizeOf, type BoardLayout } from "@/lib/layout/presets";
import { EMPTY_LAYOUT, hiddenCards, LAYOUT_KEY, parseLayout, resetLayout, resolveLayout, serializeLayout, withLayout, withPreset } from "@/lib/layout/store";
import { incompleteNote, venueCard, venueProblem } from "@/lib/multi/venueState";
import { totals, type CockpitRow } from "@/lib/multi/merge";
import { REGISTRY } from "@/components/card/registry";
import { CARD_META } from "@/components/card/meta";
import Board from "@/components/board/Board";
import PresetSwitch from "@/components/board/PresetSwitch";
import { failedVenue } from "@/components/cards/WalletsCard";
import { addLabel } from "@/components/cards/ClosestCard";
import { BoardProvider, type BoardData } from "@/components/board/context";
import { REDEAL_TECHNIQUE } from "@/lib/ui/redeal";
import type { LendingRow } from "../lib/lending/rows";
import { syntheticKey } from "./synthetic";

describe("presets", () => {
  it("are the three roles, in the spec's card order", () => {
    expect([...PRESET_IDS]).toEqual(["perps", "borrower", "all"]);
    expect(PRESETS.perps.label).toBe("Perps trader");
    expect(PRESETS.borrower.label).toBe("Borrower");
    expect(PRESETS.all.label).toBe("Everything");
    // copy review 2026-12-08: one "SOL move" card; no Add collateral card on Perps trader (the action is on each row)
    expect(PRESETS.perps.order).toEqual(["closest", "summary", "whatif", "jup", "phx", "gmt", "hl", "map", "move", "alerts", "trust", "wallets"]);
    // the spec's list plus "collateral": the only way to Add collateral from a board without positions tables
    expect(PRESETS.borrower.order).toEqual(["closest", "lendlvl", "borrow", "move", "alerts", "map", "wallets", "collateral", "pro", "trust"]);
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
    expect(defaultSize("move")).toBe("s");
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
  it("has a component, a title and sizes for every card id; a tag only for a real venue or market; method text for the info popover", () => {
    expect(Object.keys(REGISTRY).sort()).toEqual([...CARD_IDS].sort());
    for (const id of CARD_IDS) {
      const c = REGISTRY[id];
      expect(c.Component).toBeTypeOf("function");
      expect(c.title.length).toBeGreaterThan(2);
      if (c.venue !== undefined) expect(["Jupiter Perps", "SOL"]).toContain(c.venue);
      if (c.provenance !== undefined) expect(c.anchor).toBeTruthy();
      expect(c.sizes).toBe(CARD_SIZES[id]);
      expect(c.sizes.length).toBeGreaterThan(0);
    }
    // the venue is the card's title (two cards titled "Positions" could not be told apart)
    expect(CARD_META.jup.title).toBe("Jupiter Perps");
    expect(CARD_META.phx.title).toBe("Phoenix");
    for (const id of ["closest", "summary", "whatif", "jup", "phx", "map", "move", "alerts", "lendlvl", "borrow", "collateral"] as const) expect(CARD_META[id].provenance!.length).toBeGreaterThan(8);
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
    expect(venueCard([{ data: {}, at: now - 5_000 }, { data: {}, at: now - 7 * 3_600_000, error: "HTTP 429" }], now)).toEqual({ state: "degraded", failed: 1, total: 2, missing: 0, stale: 1, ageMs: 7 * 3_600_000, error: "HTTP 429" });
  });
  it("a wallet whose read failed and never loaded is NOT hidden behind another wallet that loaded", () => {
    const v = venueCard([{ error: "HTTP 500" }, { data: {}, at: now - 5_000 }], now);
    expect(v).toEqual({ state: "degraded", failed: 1, total: 2, missing: 1, stale: 0, ageMs: null, error: "HTTP 500" });
    expect(venueProblem("Jupiter Perps", v)).toBe("Jupiter Perps: 1 of 2 wallets failed");
    // while the failed wallet is being retried it is loading, not failed
    expect(venueCard([{ error: "HTTP 500", inflight: true }, { data: {}, at: now - 5_000 }], now)).toEqual({ state: "ready" });
    expect(incompleteNote({ jupiter: v, phoenix: { state: "ready" }, gmtrade: { state: "ready" }, hyperliquid: { state: "ready" } })).toBe("May be missing positions. Jupiter Perps: 1 of 2 wallets failed.");
    expect(incompleteNote({ jupiter: { state: "ready" }, phoenix: { state: "error", error: "x" } })).toBe("May be missing positions. Phoenix could not be read.");
    expect(incompleteNote({ jupiter: { state: "ready" }, phoenix: { state: "ready" }, gmtrade: { state: "ready" }, hyperliquid: { state: "ready" } })).toBeNull();
    expect(incompleteNote({ jupiter: { state: "loading" }, phoenix: { state: "ready" }, gmtrade: { state: "ready" }, hyperliquid: { state: "ready" } })).toBeNull();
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
    loadingFirst: false, venues: { jupiter: { state: "ready" }, phoenix: { state: "ready" }, gmtrade: { state: "ready" }, hyperliquid: { state: "ready" } }, whatIf: [], whatIfTags: {}, maps: {}, marks: { SOL: 60 },
    incomplete: null, connected: false, alertsFor: null, openAlerts: () => {}, waitlistEnabled: false, select: () => {}, addCollateral: () => {}, canAdd: () => false, retry: () => {}, retryAll: () => {}, focusCard: () => {},
    lending: lendingData([]),
    ...over,
  };
}
// Synthetic borrow positions (made-up numbers, synthetic owner).
const lrow = (i: number, over: Partial<LendingRow>): LendingRow => ({
  id: `kamino:L${i}`, protocol: "kamino", account: `L${i}`, market: "Main market",
  collateral: [{ mint: "m1", symbol: "JitoSOL", amount: 10, usd: 1500, sol: true }], debt: [{ mint: "m2", symbol: "USDC", amount: 1000, usd: 1000, sol: false }],
  collateralUsd: 1500, debtUsd: 1000, health: 1.2, buffer: 1 - 1 / 1.2, ltv: 0.66, liqLtv: 0.8, trigger: "sol-down", solPrice: 60, liqPrice: 60 * 0.83, distance: 0.17,
  state: "safe", priceAgeS: 20, exposure: null, notes: [], rowId: `${OWNER}|kamino:L${i}`, owner: OWNER, ...over,
});
function lendingData(rows: LendingRow[], over: Partial<BoardData["lending"]> = {}): BoardData["lending"] {
  return { rows, state: { card: { state: "ready" }, failed: {}, problem: null, total: 1, pending: 0, pendingNote: null }, loading: false, depositOnly: 0, calls: { gma: 1, gpa: 0, tok: 0, wallets: 1, at: 1 }, retryAll: () => {}, ...over };
}
const render = (layout: BoardLayout, d: BoardData) => renderToStaticMarkup(h(BoardProvider, { value: d }, h(Board, { layout })));
const cardsIn = (html: string) => [...html.matchAll(/<article class="wcard[^"]*" data-card="([\w-]+)" data-size="([sml])"/g)].map((m) => `${m[1]}:${m[2]}`);
const card = (html: string, id: string) => html.slice(html.indexOf(`data-card="${id}"`), html.indexOf("</article>", html.indexOf(`data-card="${id}"`)));

describe("board", () => {
  const rows = [row(0, "jupiter", 0.058), row(1, "jupiter", 0.21), row(2, "phoenix", 0.33)];
  it("deals each preset: its cards, in order, at their sizes, each with a view-transition name", () => {
    for (const p of PRESET_IDS) {
      const html = render(presetLayout(p), data(rows, { waitlistEnabled: true }));
      expect(cardsIn(html)).toEqual(PRESETS[p].order.map((id) => `${id}:${sizeOf(presetLayout(p), id)}`));
      for (const id of PRESETS[p].order) expect(html).toContain(`view-transition-name:c-${id}`);
      // sign-ups off: the Pro alerts card is not rendered at all (nothing to do there)
      expect(cardsIn(render(presetLayout(p), data(rows)))).toEqual(PRESETS[p].order.filter((id) => id !== "pro").map((id) => `${id}:${sizeOf(presetLayout(p), id)}`));
    }
    expect(cardsIn(render(presetLayout("borrower"), data(rows)))).toContain("borrow:l");
  });
  it("splits the totals into Closest and Summary and the positions per venue", () => {
    const html = render(presetLayout("perps"), data(rows));
    expect(card(html, "closest")).toMatch(/data-level="watch"/);
    expect(card(html, "closest")).toContain('<span class="sr-only">5.8%</span>');
    expect(card(html, "closest")).toContain("liquidates at");
    expect(card(html, "summary")).toMatch(/data-testid="total-positions" data-value="3"/);
    expect(card(html, "jup").match(/<tr role="row" data-position=/g)).toHaveLength(2);
    expect(card(html, "phx").match(/<tr role="row" data-position=/g)).toHaveLength(1);
    expect(card(html, "jup")).toContain("Jupiter Perps");
  });
  it("Borrow positions: one row per position with collateral, debt, health, the SOL liquidation price and distance", () => {
    const rs = [lrow(1, { distance: 0.042, state: "risk", liqPrice: 57.48 }), lrow(2, { protocol: "marginfi", id: "marginfi:L2", rowId: `${OWNER}|marginfi:L2`, market: "Main group", ltv: null, liqLtv: null })];
    const c = card(render(presetLayout("borrower"), data(rows, { lending: lendingData(rs) })), "borrow");
    expect(c).toMatch(/data-state="live"/);
    expect(c).not.toContain("Planned");
    expect(c.match(/<tr role="row" data-position=/g)).toHaveLength(2);
    for (const t of ["JitoSOL / USDC", "Kamino · Main market", "marginfi · Main group", "$1,500.00", "1.20×", "LTV 66.0% / liq. 80.0%", "$57.48", "if SOL falls to", "4.2%", "maint. assets / liabilities"]) expect(c).toContain(t);
    expect(c).toMatch(/data-level="danger"/);
  });
  it("Borrow positions: SOL does not trigger it -> the health buffer, labelled; unpriced -> Unknown, no number", () => {
    const hedged = lrow(1, { trigger: "hedged", liqPrice: null, distance: null, health: 1.05, buffer: 1 - 1 / 1.05, state: "risk" });
    const unpriced = lrow(2, { trigger: "unpriced", liqPrice: null, distance: null, health: null, buffer: null, ltv: null, liqLtv: null, state: "unknown", collateralUsd: NaN });
    const c = card(render(presetLayout("borrower"), data(rows, { lending: lendingData([hedged, unpriced]) })), "borrow");
    expect(c).toContain("no SOL trigger");
    expect(c).toContain("health buffer, not a SOL move");
    expect(c).toContain('data-l="Health buffer"');
    expect(c).toContain("4.8%");
    expect(c).toMatch(/data-trigger="unpriced"[^>]*>/);
    expect(c.slice(c.indexOf('data-trigger="unpriced"'))).toMatch(/data-level="unknown"/);
  });
  it("Borrow positions fail closed: a protocol that could not be read is an error or a notice, never 'No borrow positions'", () => {
    const failed = { card: { state: "ready" as const }, failed: { marginfi: 1 }, problem: "marginfi could not be read for 1 of 1 wallet", total: 1, pending: 0, pendingNote: null };
    const none = card(render(presetLayout("borrower"), data(rows, { lending: lendingData([], { state: failed }) })), "borrow");
    expect(none).toMatch(/data-state="error"/);
    expect(none).toContain("marginfi could not be read for 1 of 1 wallet");
    expect(none).not.toContain("No borrow positions");
    const some = card(render(presetLayout("borrower"), data(rows, { lending: lendingData([lrow(1, {})], { state: failed }) })), "borrow");
    expect(some).toMatch(/data-state="live"/);
    expect(some).toMatch(/class="wcard-notice".*marginfi could not be read.*Retry.*<table/s);
    const empty = card(render(presetLayout("borrower"), data(rows, { lending: lendingData([], { depositOnly: 2 }) })), "borrow");
    expect(empty).toMatch(/data-state="empty"/);
    expect(empty).toContain("No borrow positions on Kamino, marginfi (main group) or Jupiter Lend. 2 deposit-only accounts not shown.");
    expect(card(render(presetLayout("borrower"), data(rows, { lending: lendingData([], { loading: true }) })), "borrow")).toMatch(/data-state="loading"/);
    // still listing (rate-limited scans) is loading / a notice, never empty or an error
    const listing = { card: { state: "ready" as const }, failed: {}, problem: null, total: 2, pending: 1, pendingNote: "Still listing positions for 1 of 2 wallets (paced to the RPC's limit; continues at each refresh)" };
    expect(card(render(presetLayout("borrower"), data(rows, { lending: lendingData([], { state: listing }) })), "borrow")).toMatch(/data-state="loading"/);
    const listingSome = card(render(presetLayout("borrower"), data(rows, { lending: lendingData([lrow(1, {})], { state: listing }) })), "borrow");
    expect(listingSome).toMatch(/data-state="live"/);
    expect(listingSome).toContain("Still listing positions for 1 of 2 wallets");
    // method text is behind the info button now, and the debug counter is gone
    expect(listingSome).toContain('aria-label="How Borrow positions is computed"');
    expect(listingSome).not.toContain("last refresh");
  });
  it("Closest: a borrow position bound by its health buffer (no SOL trigger) heads the card when it is the worst; past the threshold says so", () => {
    const hedged = lrow(3, { trigger: "hedged", liqPrice: null, distance: null, health: 1.04, buffer: 1 - 1 / 1.04, state: "risk" });
    const html = render(presetLayout("borrower"), data(rows, { lending: lendingData([hedged]), closestLending: hedged, closestLevel: "danger" }));
    expect(card(html, "closest")).toContain('data-kind="lending-buffer"');
    expect(card(html, "closest")).toContain('<span class="sr-only">3.8%</span>');
    expect(card(html, "closest")).toContain("health buffer · no SOL trigger (SOL on both sides)");
    expect(card(html, "closest")).toMatch(/data-level="danger"/);
    const past = lrow(4, { trigger: "past", distance: 0, liqPrice: null, state: "liquidated", health: 0.98 });
    const p = card(render(presetLayout("borrower"), data(rows, { lending: lendingData([past]), closestLending: past, closestLevel: "liquidated" })), "closest");
    expect(p).toContain("past the liquidation threshold now");
    expect(p).not.toContain("liquidated if SOL");
  });
  it("a Kamino row outside the main market carries a visible 'Unverified' badge; the reason is in its tooltip and on /method", () => {
    const other = lrow(6, { market: "Market Ab12…", notParityChecked: true });
    const c = card(render(presetLayout("borrower"), data(rows, { lending: lendingData([other, lrow(7, {})]) })), "borrow");
    expect(c.match(/data-not-parity-checked/g)).toHaveLength(1);
    expect(c).toMatch(/data-not-parity-checked="true" title="Unverified: only Kamino&#x27;s main market was compared with Kamino&#x27;s own numbers\.">\s*Unverified\s*<\/span>/);
  });
  it("Borrow rows show a stale price and the Jupiter Lend pricing caveat as visible text (phones have no tooltips)", () => {
    const jl = lrow(5, { protocol: "jlend", id: "jlend:L5", rowId: `${OWNER}|jlend:L5`, market: "Vault 1", stalePrice: true, priceAgeS: 250 });
    const c = card(render(presetLayout("borrower"), data(rows, { lending: lendingData([jl]) })), "borrow");
    expect(c).toContain("stale price · 4 min old");
    expect(c).toContain("Kamino oracle prices (±0.3%)");
  });
  it("Closest to liquidation takes a borrow position when it is closer (by SOL move), and Summary shows what is borrowed", () => {
    const l = lrow(1, { distance: 0.031, state: "risk", liqPrice: 58.14 });
    const html = render(presetLayout("borrower"), data(rows, { lending: lendingData([l]), closestLending: l, closestLevel: "danger" }));
    expect(card(html, "closest")).toContain('data-kind="lending"');
    expect(card(html, "closest")).toContain('<span class="sr-only">3.1%</span>');
    expect(card(html, "closest")).toContain("Kamino JitoSOL / USDC · Main market");
    expect(card(html, "closest")).toContain("liquidated if SOL falls to");
    expect(card(html, "closest")).toMatch(/data-level="danger"/);
    const all = render(presetLayout("all"), data(rows, { lending: lendingData([l]) }));
    expect(card(all, "summary")).toMatch(/data-testid="total-borrowed" data-value="1000"/);
    expect(card(all, "summary")).toContain("1 position · $1,500.00 collateral");
    // only borrow positions, no perps: Closest is live, not "No open positions"
    const only = render(presetLayout("borrower"), data([], { lending: lendingData([l]), closestLending: l, closestLevel: "danger" }));
    expect(card(only, "closest")).toMatch(/data-state="live"/);
  });
  it("card states: loading shows no number; an unreadable venue is an error, not an empty list", () => {
    const loading = render(presetLayout("perps"), data([], { loadingFirst: true, venues: { jupiter: { state: "loading" }, phoenix: { state: "loading" }, gmtrade: { state: "loading" }, hyperliquid: { state: "ready" } } }));
    for (const id of ["closest", "summary", "whatif", "jup", "phx"]) expect(card(loading, id)).toMatch(/data-state="loading"/);
    expect(card(loading, "closest")).not.toMatch(/liquidates at|data-odo|class="big/);
    const failed = render(presetLayout("perps"), data(rows.slice(0, 2), { venues: { jupiter: { state: "ready" }, phoenix: { state: "error", error: "HTTP 503" }, gmtrade: { state: "ready" }, hyperliquid: { state: "ready" } } }));
    expect(card(failed, "phx")).toMatch(/data-state="error"/);
    expect(card(failed, "phx")).toContain("Phoenix could not be read");
    expect(card(failed, "phx")).toContain("HTTP 503");
    expect(card(failed, "phx")).not.toContain("No open positions");
    const empty = render(presetLayout("perps"), data(rows.slice(0, 2)));
    expect(card(empty, "phx")).toMatch(/data-state="empty"/);
    expect(card(empty, "phx")).toContain("No Phoenix positions.");
    const stale = render(presetLayout("perps"), data(rows, { venues: { jupiter: { state: "degraded", failed: 1, total: 2, missing: 0, stale: 1, ageMs: 7 * 3_600_000, error: "x" }, phoenix: { state: "ready" }, gmtrade: { state: "ready" }, hyperliquid: { state: "ready" } } }));
    expect(card(stale, "jup")).toMatch(/data-state="stale"/);
    expect(card(stale, "jup")).toContain("stale · 7.0 h");
    expect(card(stale, "jup")).toContain("Jupiter Perps: 1 of 2 wallets failed");
  });
  it("partial venue failure is visible: never 'No open positions', a notice with retry, Closest and Summary say what may be missing", () => {
    const deg = { state: "degraded", failed: 1, total: 2, missing: 1, stale: 0, ageMs: null, error: "HTTP 500" } as const;
    const note = "May be missing positions. Jupiter Perps: 1 of 2 wallets failed.";
    // the failing venue has no rows to show -> error, not empty
    const none = render(presetLayout("perps"), data([row(2, "phoenix", 0.33)], { venues: { jupiter: deg, phoenix: { state: "ready" }, gmtrade: { state: "ready" }, hyperliquid: { state: "ready" } }, incomplete: note, closestLevel: "unknown" }));
    expect(card(none, "jup")).toMatch(/data-state="error"/);
    expect(card(none, "jup")).toContain("Jupiter Perps: 1 of 2 wallets failed");
    expect(card(none, "jup")).not.toContain("No open positions");
    expect(card(none, "jup")).toContain("Retry");
    // it has rows from the wallet that loaded -> rows + a visible notice with retry
    const some = render(presetLayout("perps"), data(rows, { venues: { jupiter: deg, phoenix: { state: "ready" }, gmtrade: { state: "ready" }, hyperliquid: { state: "ready" } }, incomplete: note, closestLevel: "unknown" }));
    expect(card(some, "jup")).toMatch(/data-state="live"/);
    expect(card(some, "jup")).toMatch(/role="status"[^>]*class="wcard-notice".*1 of 2 wallets failed.*Retry.*<table/s);
    expect(card(some, "closest")).toContain("The closest position may not be the one shown.");
    expect(card(some, "closest")).toContain(note);
    expect(card(some, "closest")).toMatch(/data-level="unknown"/);
    expect(card(some, "summary")).toContain("Totals cover only the wallets that were read.");
    // nothing readable at all and a failure: Closest is an error, not "No open positions"
    const blind = render(presetLayout("perps"), data([], { venues: { jupiter: deg, phoenix: { state: "ready" }, gmtrade: { state: "ready" }, hyperliquid: { state: "ready" } }, incomplete: note }));
    expect(card(blind, "closest")).toMatch(/data-state="error"/);
    expect(card(blind, "closest")).not.toContain("No open Jupiter Perps or Phoenix positions");
  });
  it("Wallets: one line per wallet (screen readers get every number), the read age and a failed venue in words only when something is wrong", () => {
    const d = data(rows, {
      only: null,
      summaries: { [OWNER]: { load: "stale", error: "Phoenix: HTTP 503", positions: 2, sizeUsd: 3000, closest: 0.058, burnPerHourUsd: 0.02, updatedAt: Date.now() - 40_000 } },
      tags: { [OWNER]: { address: OWNER, label: "Main", color: "#8fb0ff", access: "watch" } },
    });
    const c = card(render(presetLayout("perps"), d), "wallets");
    for (const t of ['<span class="sr-only">Positions </span>2', "$3,000.00", '<span class="sr-only">closest </span>', "5.8%", "burn per hour +$0.0200", "Read", "40 s ago", "Main", '<span class="sr-only">Watch-only</span>']) expect(c).toContain(t);
    expect(c).not.toContain("Connect to act");
    // a healthy, fresh read shows no age
    expect(card(render(presetLayout("perps"), data(rows, { summaries: { [OWNER]: { load: "ready", positions: 1, updatedAt: Date.now() - 5_000 } } })), "wallets")).not.toContain("Read ");
    expect(c).toContain("Phoenix failed: its positions may be missing or old");
    expect(c).toContain("Retry");
    expect(failedVenue({ load: "error", error: "Jupiter: a · Phoenix: b" })).toBe("both venues failed");
    expect(failedVenue({ load: "stale", error: "Jupiter: HTTP 500" })).toBe("Jupiter failed");
    expect(failedVenue({ load: "ready" })).toBeNull();
    const pending = card(render(presetLayout("perps"), data(rows, { summaries: { [OWNER]: { load: "ready", positions: 1, pending: "Phoenix" } } })), "wallets");
    expect(pending).toContain("Phoenix still loading");
    // the bell opens that wallet's own alert + Telegram inside the card, without selecting the wallet
    const closed = card(render(presetLayout("perps"), d), "wallets");
    expect(closed).toMatch(/aria-expanded="false"[^>]*aria-label="Alerts for Main"/);
    expect(closed).not.toContain("Tab alerts for Main");
    const open = card(render(presetLayout("perps"), { ...d, alertsFor: OWNER }), "wallets");
    expect(open).toMatch(/aria-expanded="true"[^>]*aria-label="Alerts for Main"/);
    expect(open).toContain('aria-label="Tab alerts for Main"');
    expect(open).toContain("Tab alerts work only while this tab is open and in front.");
    expect(open).toContain(`id="alerts-${OWNER}"`);
  });
  it("every perps position's Add collateral stays reachable from the Borrower board", () => {
    const d = data(rows, { canAdd: (r) => r.id.endsWith("t:0") || r.id.endsWith("t:1") });
    const c = card(render(presetLayout("borrower"), d), "collateral");
    expect(c.match(/aria-label="Preview: SOL long"/g)).toHaveLength(2);
    expect(card(render(presetLayout("borrower"), data(rows)), "collateral")).toContain("No position can take collateral now (SOL, USDC or USDT collateral only).");
    expect(addLabel("active", true).text).toBe("Add collateral");
    // two labels everywhere: the owner adds, anyone else previews
    expect(addLabel("mine", true).text).toBe("Add collateral");
    expect(addLabel("watch", false)).toEqual({ text: "Preview", preview: true });
    expect(addLabel("watch", true).text).toBe("Preview");
    // the Perps trader board has no Add collateral card: the action is on each Jupiter row
    expect(PRESETS.perps.order).not.toContain("collateral");
    expect(card(render(presetLayout("perps"), d), "jup")).toMatch(/Preview<\/button>/);
  });
  it("the stacked table keeps table semantics, and rows are keyed by position", () => {
    const c = card(render(presetLayout("perps"), data(rows)), "jup");
    expect(c).toMatch(/<table class="pos" role="table">/);
    expect(c.match(/role="columnheader"/g)).toHaveLength(9);
    expect(c.match(/<tr role="row" data-position=/g)).toHaveLength(2);
    expect(c.match(/<td role="cell"/g)).toHaveLength(18);
  });
  it("does not deal the default board before the stored layout was read", () => {
    const html = renderToStaticMarkup(h(BoardProvider, { value: data(rows) }, h(Board, { layout: presetLayout("perps"), hydrated: false })));
    expect(html).toMatch(/data-testid="board-skeleton"/);
    expect(html).toMatch(/aria-busy="true"/);
    expect(html).not.toContain("data-card=");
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

describe("watchlist is explicit", () => {
  it("looking at a wallet (/w/<address>) never adds it to the watchlist; only the button and the manager do", () => {
    const src = fs.readFileSync(new URL("../components/cockpit/Cockpit.tsx", import.meta.url), "utf8");
    const calls = [...src.matchAll(/watchlist\.add\b/g)].map((m) => src.slice(Math.max(0, m.index! - 30), m.index! + 40));
    expect(calls).toHaveLength(2);
    expect(calls.some((c) => c.includes("onClick={() => watchlist.add([initial!])}"))).toBe(true); // "Add to watchlist"
    expect(calls.some((c) => c.includes("onAdd={watchlist.add}"))).toBe(true); // the manager on /wallets
    for (const eff of src.split("useEffect(").slice(1)) expect(eff.slice(0, eff.indexOf("\n  }, ["))).not.toContain("watchlist.add");
    expect(src).toContain('data-testid="add-to-watchlist"');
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
    expect(css).toMatch(/@container \(max-width: 1060px\) \{[^}]*\.pos thead \{\s*position: absolute;/s);
    expect(css).not.toMatch(/\.pos thead \{ display: none/);
    const table = fs.readFileSync(new URL("../components/cockpit/PositionsTable.tsx", import.meta.url), "utf8");
    expect(table).not.toMatch(/lg:hidden|lg:block/);
  });
});

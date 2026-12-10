// Phone view of /w/<wallet> (lib/layout/phone.ts, components/phone/PhoneView.tsx): which position is on top (closest,
// alert override, a tapped row), the one-line states, the primary action, the per-device "Full view" choice, and the
// view rendered on the server with synthetic rows.
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { byPhoneRisk, lendingItem, parseView, perpsItem, phoneFocus, phoneItems, phoneState, primaryAction, VIEW_KEY, type PhoneItem } from "@/lib/layout/phone";
import type { CockpitRow } from "@/lib/multi/merge";
import type { LendingRow } from "@/lib/lending/rows";
import PhoneView, { type PhoneViewProps } from "@/components/phone/PhoneView";
import { syntheticKey } from "./synthetic";
import { jupiterLiqCost } from "@kroklabs/core/risk-core/liqCost";

const OWNER = syntheticKey("jupiter/wallet-04");
const row = (i: number, venue: "jupiter" | "phoenix", distance: number | null, over: Partial<CockpitRow> = {}): CockpitRow => ({
  id: `${OWNER}|t:${i}`, venueId: `t:${i}`, owner: OWNER, venue, market: i % 2 ? "BTC" : "SOL", side: "long", sizeUsd: 1000, collateralUsd: 200,
  entryPrice: 61, markPrice: 60, pnlUsd: -10, liquidationPrice: distance === null ? null : 60 * (1 - distance), distance,
  state: distance === null ? "unknown" : distance <= 0 ? "liquidated" : distance < 0.1 ? "risk" : "safe",
  burnPerHourUsd: 0.01, burnMethod: "measured", notes: [], account: "SOL", ahead: null,
  wallet: { address: OWNER, color: "#8fb0ff", access: "watch" }, ...over,
});
const lrow = (i: number, over: Partial<LendingRow> = {}): LendingRow => ({
  id: `kamino:L${i}`, protocol: "kamino", account: `L${i}`, market: "Main market",
  collateral: [{ mint: "m1", symbol: "JitoSOL", amount: 10, usd: 1500, sol: true }], debt: [{ mint: "m2", symbol: "USDC", amount: 1000, usd: 1000, sol: false }],
  collateralUsd: 1500, debtUsd: 1000, health: 1.2, buffer: 1 - 1 / 1.2, ltv: 0.66, liqLtv: 0.8, trigger: "sol-down", solPrice: 60, liqPrice: 60 * 0.83, distance: 0.17,
  state: "safe", priceAgeS: 20, exposure: null, notes: [], rowId: `${OWNER}|kamino:L${i}`, owner: OWNER,
  wallet: { address: OWNER, color: "#8fb0ff", access: "watch" }, ...over,
});
const yes = () => true;
const ids = (xs: PhoneItem[]) => xs.map((x) => x.id);

describe("phone view: items and order", () => {
  it("merges perps and borrow positions, closest first, liquidated first, unknown last", () => {
    const items = phoneItems(
      [row(0, "jupiter", 0.3), row(1, "phoenix", 0.04), row(2, "jupiter", null), row(3, "jupiter", -0.01)],
      [lrow(0, { distance: 0.12 }), lrow(1, { state: "unknown", distance: 0.01 })],
      yes,
      yes,
    );
    expect(ids(items)).toEqual([`${OWNER}|t:3`, `${OWNER}|t:1`, `${OWNER}|kamino:L0`, `${OWNER}|t:0`, `${OWNER}|kamino:L1`, `${OWNER}|t:2`]);
    expect([...items].sort(byPhoneRisk)).toEqual(items);
  });
  it("maps a perps row: venue, market, side, liq. price, mark, action only for Jupiter rows that can take collateral", () => {
    const j = perpsItem(row(0, "jupiter", 0.2), yes);
    expect(j).toMatchObject({ kind: "perps", venue: "Jupiter Perps", market: "SOL", side: "long", distance: 0.2, metric: "mark", mark: 60, action: "add", access: "watch" });
    expect(j.liqPrice).toBeCloseTo(48);
    expect(perpsItem(row(0, "jupiter", 0.2), () => false).action).toBeNull();
    expect(perpsItem(row(1, "phoenix", 0.2), yes).action).toBeNull();
  });
  it("maps a borrow row: the SOL distance, or the health buffer when SOL does not trigger it", () => {
    expect(lendingItem(lrow(0), yes)).toMatchObject({ kind: "lending", venue: "Kamino", market: "JitoSOL / USDC", place: "Main market", metric: "sol", distance: 0.17, mark: 60, action: "lend" });
    const hedged = lendingItem(lrow(1, { trigger: "hedged", distance: null, liqPrice: null }), () => false);
    expect(hedged.metric).toBe("buffer");
    expect(hedged.distance).toBeCloseTo(1 - 1 / 1.2);
    expect(hedged.action).toBeNull();
  });
});

describe("phone view: which position is on top", () => {
  const items = phoneItems([row(0, "jupiter", 0.3), row(1, "jupiter", 0.05), row(2, "phoenix", 0.2)], [], yes, yes);
  it("the closest by default; the rest keep their order", () => {
    const f = phoneFocus(items, null, null);
    expect(f.top?.id).toBe(`${OWNER}|t:1`);
    expect(ids(f.rest)).toEqual([`${OWNER}|t:2`, `${OWNER}|t:0`]);
    expect(f.fromAlert).toBe(false);
  });
  it("the alert's position overrides the closest", () => {
    const f = phoneFocus(items, null, `${OWNER}|t:0`);
    expect(f.top?.id).toBe(`${OWNER}|t:0`);
    expect(f.fromAlert).toBe(true);
    expect(ids(f.rest)).toEqual([`${OWNER}|t:1`, `${OWNER}|t:2`]);
  });
  it("a tapped row overrides the alert; tapping the alert's own row keeps the note", () => {
    expect(phoneFocus(items, `${OWNER}|t:2`, `${OWNER}|t:0`)).toMatchObject({ top: { id: `${OWNER}|t:2` }, fromAlert: false });
    expect(phoneFocus(items, `${OWNER}|t:0`, `${OWNER}|t:0`).fromAlert).toBe(true);
  });
  it("an alert or tapped position that is no longer open falls back to the closest", () => {
    expect(phoneFocus(items, `${OWNER}|gone`, `${OWNER}|gone2`)).toMatchObject({ top: { id: `${OWNER}|t:1` }, fromAlert: false });
  });
  it("nothing open: no top, no rest", () => {
    expect(phoneFocus([], null, `${OWNER}|t:0`)).toEqual({ top: null, rest: [], fromAlert: false });
  });
});

describe("phone view: one-line states (fail closed)", () => {
  const base = { items: 0, loadingFirst: false, lendLoading: false, incomplete: null, alertPending: false };
  it("loading, error, empty, ready", () => {
    expect(phoneState({ ...base, loadingFirst: true })).toBe("loading");
    expect(phoneState({ ...base, incomplete: "May be missing positions. Phoenix could not be read." })).toBe("error");
    // a failed read with nothing to show is an error, never "No open positions", even while lending still loads
    expect(phoneState({ ...base, incomplete: "x", lendLoading: true })).toBe("error");
    expect(phoneState({ ...base, lendLoading: true })).toBe("loading");
    expect(phoneState(base)).toBe("empty");
    expect(phoneState({ ...base, items: 2, incomplete: "x" })).toBe("ready");
  });
  it("an alert whose position's venue has not answered yet waits (no other position flashes on top first)", () => {
    expect(phoneState({ ...base, items: 3, alertPending: true })).toBe("loading");
  });
});

describe("phone view: the primary action", () => {
  const item = (over: Partial<PhoneItem>): PhoneItem => ({ ...perpsItem(row(0, "jupiter", 0.2), yes), ...over });
  it("owner: the action name; anyone else: Preview; nothing when the position cannot be acted on here", () => {
    expect(primaryAction(item({ access: "active" }), false)).toEqual({ kind: "sheet", label: "Add collateral", preview: false });
    expect(primaryAction(item({ access: "mine" }), false)).toEqual({ kind: "sheet", label: "Add collateral", preview: false });
    expect(primaryAction(item({ access: "mine", action: "lend" }), false)).toEqual({ kind: "sheet", label: "Repay or add", preview: false });
    expect(primaryAction(item({ access: "watch" }), false)).toEqual({ kind: "sheet", label: "Preview", preview: true });
    expect(primaryAction(item({ action: null }), false)).toBeNull();
    expect(primaryAction(item({ action: null }), true)).toBeNull();
    expect(primaryAction(null, false)).toBeNull();
  });
  it("a phone browser without a wallet: open the page in the wallet's browser, preview stays one tap away", () => {
    expect(primaryAction(item({ access: "mine" }), true)).toEqual({ kind: "wallet", label: "Open in wallet", secondary: { kind: "sheet", label: "Preview", preview: true } });
  });
});

describe("phone view: the per-device choice", () => {
  const mem = new Map<string, string>();
  const g = globalThis as Record<string, unknown>;
  beforeEach(() => {
    mem.clear();
    g.window = { addEventListener: () => {}, removeEventListener: () => {} };
    g.localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
  });
  afterEach(() => {
    delete g.window;
    delete g.localStorage;
  });
  it("reads tolerantly: only a stored \"full\" means the board", () => {
    expect(parseView(null)).toBe("phone");
    expect(parseView('"full"')).toBe("full");
    expect(parseView('"phone"')).toBe("phone");
    expect(parseView("full")).toBe("phone");
    expect(parseView("{")).toBe("phone");
  });
  it("Full view is remembered in this browser and read back by the next page load", async () => {
    const { createLocalStore } = await import("@/lib/hooks/localStore");
    const { viewStore } = await import("@/lib/hooks/usePhoneView");
    expect(viewStore.get()).toBe("phone");
    viewStore.set(() => "full");
    expect(mem.get(VIEW_KEY)).toBe('"full"');
    // a fresh page load (a new store over the same key) starts on the board
    expect(createLocalStore(VIEW_KEY, parseView, "phone").get()).toBe("full");
    viewStore.set(() => "phone");
    expect(createLocalStore(VIEW_KEY, parseView, "phone").get()).toBe("phone");
  });
});

describe("phone view: rendered", () => {
  const props = (over: Partial<PhoneViewProps> = {}): PhoneViewProps => ({
    wallet: { address: OWNER, color: "#8fb0ff", access: "watch" },
    rows: [row(0, "jupiter", 0.3), row(1, "jupiter", 0.06), row(2, "phoenix", 0.2)],
    lending: [],
    canAdd: yes,
    canActLending: yes,
    onAdd: () => {},
    onLend: () => {},
    alert: null,
    loadingFirst: false,
    lendLoading: false,
    incomplete: null,
    onRetry: () => {},
    onFullView: () => {},
    ...over,
  });
  const render = (p: PhoneViewProps) => renderToStaticMarkup(h(PhoneView, p));
  const top = (html: string) => {
    const at = html.lastIndexOf("<section", html.indexOf('data-testid="phone-top"'));
    return at < 0 ? "" : html.slice(at, html.indexOf("</section>", at));
  };

  it("the closest position on top with its distance, liq. price, mark, level and one action; the rest as rows", () => {
    const html = render(props());
    expect(html).toContain('data-state="ready"');
    const t = top(html);
    expect(t).toContain(`data-position="${OWNER}|t:1"`);
    expect(t).toContain('data-level="watch"');
    expect(t).toContain('<span class="sr-only">6.0%</span>');
    expect(t).toContain("Liq. price");
    expect(t).toContain("$56.40");
    expect(t).toContain("Mark");
    expect(t).toContain("Jupiter Perps");
    expect(t.match(/data-testid="phone-action"/g)).toHaveLength(1);
    expect(t).toContain("Preview");
    expect(html.match(/<button type="button" class="wl[^"]*" data-level="[a-z]+" data-position=/g)).toHaveLength(2);
    expect(html).toContain("Other positions · 2");
    expect(html).toContain("Full view");
    expect(html).not.toContain("From your alert");
    // the phone view has no board, map, what-if or wallet manager
    expect(html).not.toMatch(/data-card=|What-if|Full map/);
  });
  it("the top position shows what a liquidation would cost, one line with its info popover; rows do not", () => {
    const liqCost = jupiterLiqCost({ sizeUsd: 1000, maxLossUsd: 2 + 0.6, closeFeeUsd: 0.6, borrowFeeUsd: 0 });
    const html = render(props({ rows: [row(0, "jupiter", 0.3, { liqCost }), row(1, "jupiter", 0.06, { liqCost })] }));
    const t = top(html);
    expect(t).toContain('data-testid="liq-cost"');
    expect(t).toContain("If liquidated");
    expect(t).toContain("≈ $2.00 penalty · whole $1.0k position closed");
    expect(t).toContain("How the liquidation cost is computed");
    expect(html.match(/data-testid="liq-cost"/g)).toHaveLength(1);
    expect(phoneItems([row(0, "jupiter", 0.3, { liqCost })], [], yes, yes)[0].liqCost).toBe(liqCost);
  });
  it("an alert link: its position on top with the one-line note", () => {
    const html = render(props({ alert: { id: `${OWNER}|t:0`, missing: null, venue: "Jupiter Perps" } }));
    expect(top(html)).toContain(`data-position="${OWNER}|t:0"`);
    expect(html).toContain("From your alert");
    expect(html.indexOf("From your alert")).toBeLessThan(html.indexOf('data-testid="phone-top"'));
  });
  it("an alert whose position closed: one line, then the closest", () => {
    const html = render(props({ alert: { id: null, missing: "closed", venue: "Jupiter Perps" } }));
    expect(html).toContain("From your alert: that position is no longer open.");
    expect(top(html)).toContain(`data-position="${OWNER}|t:1"`);
  });
  it("the owner gets the action name; a borrow position gets Repay or add", () => {
    const mine = { address: OWNER, color: "#8fb0ff", access: "mine" as const };
    expect(top(render(props({ rows: [row(0, "jupiter", 0.2, { wallet: mine })] })))).toContain("Add collateral");
    expect(top(render(props({ rows: [], lending: [lrow(0, { wallet: mine })] })))).toContain("Repay or add");
    // Phoenix: nothing to do here, so no action button at all
    expect(top(render(props({ rows: [row(1, "phoenix", 0.2)] })))).not.toContain("phone-action");
  });
  it("loading, empty and error are one line each, no tall empty cards", () => {
    for (const [p, state, text] of [
      [props({ rows: [], loadingFirst: true }), "loading", "Reading positions…"],
      [props({ rows: [] }), "empty", "No open positions on perps or lending."],
      [props({ rows: [], incomplete: "May be missing positions. Phoenix could not be read." }), "error", "Phoenix could not be read. Retrying."],
    ] as const) {
      const html = render(p);
      expect(html).toContain(`data-state="${state}"`);
      expect(html).toContain(text);
      expect(html).not.toContain("phone-top");
      expect(html).not.toContain("wcard");
    }
  });
  it("touch targets: the action, rows and Full view are at least 44 px (lg buttons, 48 px rows)", () => {
    const html = render(props());
    expect(html).toMatch(/class="btn btn-primary btn-lg w-full" data-testid="phone-action"/);
    expect(html).toMatch(/class="btn btn-ghost btn-lg[^"]*" data-testid="full-view"/);
    expect(html).toMatch(/class="wl min-h-12 /);
  });
  it("the cockpit loads the phone view lazily and keeps the board for desktops and for a device that chose Full view", () => {
    const src = fs.readFileSync("components/cockpit/Cockpit.tsx", "utf8");
    expect(src).toMatch(/dynamic\(\(\) => import\("\.\.\/phone\/PhoneView"\)/);
    expect(src).toMatch(/showPhone = onWalletPage && hydrated && phoneView\.phone && phoneView\.choice === "phone"/);
  });
});

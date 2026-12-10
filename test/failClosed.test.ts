// H3: unknown risk is never "safe"; read errors are errors, never "no positions".
import { describe, expect, it } from "vitest";
import { PhoenixHttpError } from "../lib/phoenix/client";
import { parseTraderState, type PhoenixAccount, type PhoenixPosition } from "@kroklabs/core/phoenix/trader";
import { unifyPhoenix } from "@kroklabs/core/risk-core/unify";
import { evaluate, whatIfFromPhoenix } from "@kroklabs/core/risk-core/whatIf";
import { totals, walletRows, STALE_NOTE, type CockpitRow } from "../lib/multi/merge";
import { venueStale } from "../lib/multi/loader";
import { readWatched, statusText } from "../lib/alerts/readWallet";
import { alertLink, highlightCard, isPositionId, parseAlertParams, venueOfPosition } from "../lib/alerts/deeplink";
import type { LendingPosition } from "@kroklabs/core/lending/wallet";
import { syntheticKey } from "./synthetic";

const amt = (v: number, decimals = 6) => ({ value: String(v), decimals, ui: "" });
function trader(margin: Record<string, unknown> | undefined, extra: Record<string, unknown> = {}) {
  return {
    authority: "A",
    slot: 1,
    snapshot: {
      subaccounts: [
        {
          subaccountIndex: 0,
          collateral: "1000000000",
          positions: [{ symbol: "SOL", entryPriceUsd: "100", virtualQuotePositionLots: "-1000000000", basePositionLots: "10" }],
          margin,
          ...extra,
        },
      ],
    },
  };
}
const posMargin = (liq: number | null) => ({
  effectiveCollateral: amt(1_000_000_000),
  maintenanceMargin: amt(50_000_000),
  riskState: "healthy",
  positions: { SOL: { positionValue: amt(1_000_000_000), maintenanceMargin: amt(50_000_000), ...(liq === null ? {} : { liquidationPrice: amt(liq) }) } },
});

describe("Phoenix liquidation kind", () => {
  it("positive price -> price; distance-based state", () => {
    const p = parseTraderState(trader(posMargin(50_000_000)), "A").positions[0];
    expect(p.liqKind).toBe("price");
    expect(unifyPhoenix(p, null).state).toBe("safe"); // mark 100, liq 50 -> 50% away
  });
  it("explicit negative value on a healthy subaccount -> none -> Safe", () => {
    const p = parseTraderState(trader(posMargin(-1)), "A").positions[0];
    expect(p.liqKind).toBe("none");
    expect(unifyPhoenix(p, null).state).toBe("safe");
  });
  it("missing margin block -> Unknown, not Safe", () => {
    const p = parseTraderState(trader(undefined), "A").positions[0];
    expect(p.liqKind).toBe("unknown");
    const u = unifyPhoenix(p, null);
    expect(u.state).toBe("unknown");
    expect(u.distance).toBeNull();
  });
  it("missing liquidationPrice for the position -> Unknown", () => {
    expect(unifyPhoenix(parseTraderState(trader(posMargin(null)), "A").positions[0], null).state).toBe("unknown");
  });
  it("marginError -> Unknown with the API's message in the notes", () => {
    const u = unifyPhoenix(parseTraderState(trader(posMargin(-1), { marginError: "oracle stale" }), "A").positions[0], null);
    expect(u.state).toBe("unknown");
    expect(u.notes.join(" ")).toMatch(/oracle stale/);
  });
  it("negative value but non-healthy risk state -> Unknown", () => {
    const m = { ...posMargin(-1), riskState: "unhealthy" };
    const u = unifyPhoenix(parseTraderState(trader(m), "A").positions[0], null);
    expect(u.state).toBe("unknown");
    expect(u.notes.join(" ")).toMatch(/unhealthy/);
  });
  it("what-if slider: unknown stays unknown at every price", () => {
    const p = parseTraderState(trader(undefined), "A").positions[0] as PhoenixPosition;
    const w = whatIfFromPhoenix({ ...p, markPriceUsd: 100 })!;
    expect(evaluate(w, 0).state).toBe("unknown");
    expect(evaluate(w, -0.5).state).toBe("unknown");
  });
});

describe("cockpit totals and stale venues", () => {
  const row = (state: CockpitRow["state"], distance: number | null): CockpitRow =>
    ({ id: Math.random().toString(), state, distance, sizeUsd: 1, burnPerHourUsd: null, owner: "o" }) as CockpitRow;
  it("unknown rows are counted, and never chosen as the 'closest' (safe) row", () => {
    const t = totals([row("safe", 0.5), row("unknown", 0.01), row("unknown", null)]);
    expect(t.unknown).toBe(2);
    expect(t.closest?.distance).toBe(0.5);
  });
  it("a venue failing for > 60 s turns its rows Unknown (numbers kept, note added)", () => {
    expect(venueStale({ data: {}, error: "x", at: 0 }, 61_000)).toBe(true);
    expect(venueStale({ data: {}, error: "x", at: 0 }, 30_000)).toBe(false);
    expect(venueStale({ data: {}, at: 0 }, 999_999)).toBe(false);
    const phx: PhoenixAccount = parseTraderState(trader(posMargin(50_000_000)), "A");
    const rows = walletRows("A", { phx, stale: { phx: true } }, { marks: {}, rates: {}, maps: {} });
    expect(rows[0].state).toBe("unknown");
    expect(rows[0].notes).toContain(STALE_NOTE);
  });
});

describe("Telegram path: read errors are errors", () => {
  const ok = { jupiter: async () => ({ positions: [] }) as any, marks: async () => ({}), phoenix: async () => null };
  it("all venues fine and empty -> 'no open positions'", async () => {
    expect(await statusText("WalletAAAA1111", ok)).toMatch(/no open Jupiter Perps or Phoenix positions/);
  });
  it("a failing venue -> 'could not read', never 'no positions'", async () => {
    const deps = { ...ok, jupiter: async () => { throw new Error("rpc 429"); } };
    const r = await readWatched("W", deps);
    expect(r.errors[0]).toMatch(/Jupiter Perps: rpc 429/);
    const t = await statusText("WalletAAAA1111", deps);
    expect(t).toMatch(/could not read Jupiter Perps/);
    expect(t).not.toMatch(/no open/);
  });
  it("PhoenixHttpError is exported for the 404 = no account rule", () => {
    expect(new PhoenixHttpError(404, null, "u").status).toBe(404);
  });
});

describe("Telegram path: borrow positions (lib/lending)", () => {
  const OBL = syntheticKey("lending/telegram-obligation");
  const ok = { jupiter: async () => ({ positions: [] }) as any, marks: async () => ({}), phoenix: async () => null };
  const pos = (over: Partial<LendingPosition>): LendingPosition => ({
    id: `kamino:${OBL}`, protocol: "kamino", account: OBL, market: "Main market",
    collateral: [{ mint: "m", symbol: "JitoSOL", amount: 10, usd: 1500, sol: true }], debt: [{ mint: "u", symbol: "USDC", amount: 1000, usd: 1000, sol: false }],
    collateralUsd: 1500, debtUsd: 1000, health: 1.05, buffer: 1 - 1 / 1.05, ltv: 0.7, liqLtv: 0.75, trigger: "sol-down", solPrice: 60, liqPrice: 57, distance: 0.05,
    state: "risk", priceAgeS: 10, exposure: null, notes: [], ...over,
  });
  it("a borrow position is watched by its SOL distance, labelled by protocol and pair, with where SOL liquidates it", async () => {
    const lending = async () => ({ positions: [pos({})], depositOnly: 0, failed: {} });
    const r = await readWatched("W", { ...ok, lending });
    expect(r.errors).toEqual([]);
    expect(r.items).toEqual([expect.objectContaining({ id: `kamino:${OBL}`, label: "Kamino JitoSOL / USDC", distance: 0.05, liquidated: false, price: { asset: "SOL", mark: 60, liq: 57 } })]);
    expect(await statusText("WalletAAAA1111", { ...ok, lending })).toContain("• Danger · Kamino JitoSOL / USDC: 5.0% SOL move to liquidation (liquidated if SOL falls to $57.00)");
  });
  it("past the threshold alerts as liquidated; no SOL trigger is watched on its health buffer", async () => {
    const lending = async () => ({ positions: [pos({ trigger: "past", distance: 0, state: "liquidated", liqPrice: null }), pos({ id: `marginfi:${OBL}`, protocol: "marginfi", trigger: "hedged", distance: null, liqPrice: null, state: "risk" })], depositOnly: 0, failed: {} });
    const r = await readWatched("W", { ...ok, lending });
    expect(r.items[0]).toMatchObject({ liquidated: true });
    expect(r.items[1]).toMatchObject({ metric: "buffer", liquidated: false });
    expect(r.items[1].distance).toBeCloseTo(1 - 1 / 1.05, 12);
    const t = await statusText("WalletAAAA1111", { ...ok, lending });
    expect(t).toContain("past its liquidation threshold");
    expect(t).toContain("health buffer 4.8% (no SOL trigger");
  });
  it("a protocol that could not be read is an error, never 'no borrow positions'", async () => {
    const lending = async () => ({ positions: [], depositOnly: 0, failed: { marginfi: "HTTP 503" } });
    const r = await readWatched("W", { ...ok, lending });
    expect(r.errors).toEqual(["marginfi: HTTP 503"]);
    const t = await statusText("WalletAAAA1111", { ...ok, lending });
    expect(t).toMatch(/could not read marginfi: HTTP 503/);
    expect(t).not.toMatch(/no borrow positions/);
    const thrown = await readWatched("W", { ...ok, lending: async () => { throw new Error("rpc 429"); } });
    expect(thrown.errors[0]).toMatch(/Lending .*rpc 429/);
    expect(await statusText("WalletAAAA1111", { ...ok, lending: async () => ({ positions: [], depositOnly: 0, failed: {} }) })).toMatch(/no open Jupiter Perps or Phoenix positions and no borrow positions/);
  });
  it("the alert link of a borrow position opens its wallet with the position; only Kamino and marginfi get the action hint", () => {
    const W = "11111111111111111111111111111112";
    expect(alertLink("https://example.org", W, `kamino:${OBL}`)).toBe(`https://example.org/w/${W}?pos=kamino%3A${OBL}&act=add`);
    expect(alertLink("https://example.org", W, `marginfi:${OBL}`)).toBe(`https://example.org/w/${W}?pos=marginfi%3A${OBL}&act=add`);
    expect(alertLink("https://example.org", W, `jlend:${OBL}`)).toBe(`https://example.org/w/${W}?pos=jlend%3A${OBL}`);
    expect(parseAlertParams(`?pos=marginfi:${OBL}&act=add`)).toEqual({ pos: `marginfi:${OBL}`, add: true });
    expect(parseAlertParams(`?pos=kamino:${OBL}&act=add`)).toEqual({ pos: `kamino:${OBL}`, add: true });
    expect(parseAlertParams(`?pos=jlend:${OBL}&act=add`)).toEqual({ pos: `jlend:${OBL}`, add: false });
    expect(venueOfPosition(`marginfi:${OBL}`)).toBe("lending");
    expect(highlightCard(["closest", "borrow"], "lending")).toBe("borrow");
    expect(highlightCard(["closest", "jup"], "lending")).toBeNull();
    expect(isPositionId(`aave:${OBL}`)).toBe(false);
  });
});

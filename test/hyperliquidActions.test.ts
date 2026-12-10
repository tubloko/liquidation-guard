// Hyperliquid actions in the app: the preview's position from Hyperliquid's numbers (lib/hyperliquid/act/exchange.ts
// hlPos), the EVM wallet's error mapping and the wiring (alert links, phone actions, metrics names). Build, math, guard,
// exchange answers and the one-time key: the open core's tests (packages/core/test/hyperliquidActions.test.ts).
import { describe, expect, it } from "vitest";
import { hlPos } from "../lib/hyperliquid/act/exchange";
import { primaryAction, perpsItem } from "../lib/layout/phone";
import type { CockpitRow } from "../lib/multi/merge";
import { isChainMismatch, walletError } from "../lib/wallet/evm";
import { alertLink, parseAlertParams } from "../lib/alerts/deeplink";
import { parseMine, recordConnection } from "../lib/watchlist/access";
import { ACTION_NAMES } from "../lib/metrics/shared";


describe("preview inputs", () => {
  it("hlPos takes the mark from positionValue and l from the tier at the liquidation price", () => {
    const p = hlPos({ coin: "ETH", dex: "", szi: -2, entryPx: 1, positionValue: 3000, unrealizedPnl: 0, liquidationPx: 2000, marginUsed: 100, marginMode: "cross", leverage: 10, maxLeverage: 25, fundingSinceOpen: null }, [{ lowerBound: 0, maxLeverage: 25 }]);
    expect(p).toEqual({ side: "short", size: 2, mark: 1500, liq: 2000, l: 0.02, margin: "cross" });
  });
});

describe("wallet errors", () => {
  it("recognises the wallets' chain-mismatch refusal", () => {
    expect(isChainMismatch('Provided chainId "1337" must match the active chainId "42161"')).toBe(true);
    expect(isChainMismatch("chainId should be same as current chainId")).toBe(true);
    expect(isChainMismatch("User rejected the request.")).toBe(false);
    expect(walletError({ code: 4001, message: "User rejected the request." })).toBe("Request declined in the wallet.");
  });
});

describe("wiring", () => {
  it("alerts link Hyperliquid positions with act=add", () => {
    const owner = "0x" + "ab".repeat(20);
    expect(alertLink("https://example.com", owner, "hl:BTC")).toBe(`https://example.com/w/${owner}?pos=hl%3ABTC&act=add`);
    expect(parseAlertParams("?pos=hl%3Axyz%3ANVDA&act=add")).toEqual({ pos: "hl:xyz:NVDA", add: true });
  });
  it("EVM accounts can be mine", () => {
    const a = "0x" + "cd".repeat(20);
    const m = recordConnection({}, a, "Rabby", 5);
    expect(m[a]?.via).toBe("Rabby");
    expect(parseMine(JSON.stringify(m))[a]).toBeTruthy();
    expect(recordConnection({}, a.toUpperCase(), "Rabby")).toEqual({});
  });
  it("phone view: a Hyperliquid position gets Add margin (owner) or Preview, even without a Solana wallet app", () => {
    const r = { id: "0x" + "ab".repeat(20) + "|hl:BTC", venue: "hyperliquid", market: "BTC", side: "long", distance: 0.1, liquidationPrice: 1, markPrice: 2, state: "risk", wallet: { address: "x", color: "#000000", access: "active" }, venueLink: "https://app.hyperliquid.xyz/trade/BTC" } as unknown as CockpitRow;
    const item = perpsItem(r, () => true);
    expect(item.action).toBe("margin");
    expect(primaryAction(item, false)).toEqual({ kind: "sheet", label: "Add margin", preview: false });
    expect(primaryAction(item, true)).toEqual({ kind: "sheet", label: "Add margin", preview: false });
    expect(primaryAction({ ...item, access: "watch" }, true)).toEqual({ kind: "sheet", label: "Preview", preview: true });
  });
  it("counts Hyperliquid action steps", () => {
    expect(ACTION_NAMES).toEqual(expect.arrayContaining(["hyperliquid.preview", "hyperliquid.simulate", "hyperliquid.sign"]));
  });
});

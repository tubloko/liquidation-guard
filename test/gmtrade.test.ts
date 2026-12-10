// GMTrade in the app: the keeper price POST (lib/gmtrade/fetchPrices.ts), the loader, the cockpit rows / what-if /
// alerts / links, and the Telegram worker batch. Decoders, liquidation rule, wallet read and rates: the open core's
// tests (packages/core/test/gmtrade.test.ts). docs/gmtrade.md.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { b64ToBytes } from "@kroklabs/core/jupiter/bytes";
import { decodeMarket, decodePosition } from "@kroklabs/core/gmtrade/layout";
import type { Prices } from "@kroklabs/core/gmtrade/math";
import { parsePrices } from "@kroklabs/core/gmtrade/prices";
import { positionRow, type GmtradeIo } from "@kroklabs/core/gmtrade/wallet";
import { fetchPrices } from "../lib/gmtrade/fetchPrices";
import { GmtradeLoader } from "../lib/gmtrade/loader";
import { syntheticKey } from "./synthetic";
import { fixtureDir } from "./helpers";

const FIX = fixtureDir("gmtrade");
const fx = JSON.parse(fs.readFileSync(path.join(FIX, "sol-usdc.json"), "utf8")) as {
  nowSec: number;
  market: { pubkey: string; data: string };
  positions: { label: string; pubkey: string; owner: string; data: string }[];
  prices: Record<string, { pubkey: string; price: { ts: number; min: string; max: string; isOpen: boolean } }>;
};
const market = decodeMarket(fx.market.pubkey, b64ToBytes(fx.market.data));
const positions = fx.positions.map((p) => decodePosition(p.pubkey, b64ToBytes(p.data)));
const DEC: Record<string, { name: string; decimals: number }> = {
  So1Zu7vPQQxrguzUehKAyVLpjcc769zxgBuDAsxTUMH: { name: "SOL", decimals: 9 },
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: { name: "USDC", decimals: 6 },
};
const prices: Prices = parsePrices({ data: { tokens: Object.values(fx.prices).map((t) => ({ ...t, meta: DEC[t.pubkey] })) } });

describe("GMTrade prices (keeper API POST)", () => {
  it("asks for every Store token (no mint list), then by mint only for what is missing, 100 per request", async () => {
    const bodies: string[] = [];
    const usdc = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
    const fake = (async (_u: string, init: { body: string }) => {
      bodies.push(JSON.parse(init.body).query);
      const tok = (k: string) => ({ pubkey: k, price: { ts: 1, min: "100", max: "101", isOpen: true }, meta: { name: "T", decimals: 6 } });
      return { ok: true, json: async () => ({ data: { tokens: bodies.length === 1 ? [tok(usdc)] : [] } }) };
    }) as unknown as typeof fetch;
    const extra = Array.from({ length: 150 }, (_, i) => syntheticKey(`gmtrade/mint-${i}`));
    const p = await fetchPrices([usdc, ...extra], { fetchImpl: fake });
    expect(Object.keys(p)).toEqual([usdc]);
    expect(bodies[0]).not.toContain("pubkeys");
    expect(bodies.length).toBe(3); // 150 missing mints: 100 + 50
    expect(bodies[1]).toContain(extra[0]);
    expect(bodies[1]).not.toContain(usdc);
  });
});

// ---- wallet read and loader with a fake chain ------------------------------------------------------------------
const W = syntheticKey("gmtrade/wallet-a"), W2 = syntheticKey("gmtrade/wallet-b");
function fakeIo(opts: { owners?: Record<string, string[]>; failGpa?: string; prices?: Prices } = {}) {
  const calls = { gpa: [] as unknown[][], gma: [] as string[][], prices: [] as string[][] };
  const byKey = new Map<string, Uint8Array>([[fx.market.pubkey, b64ToBytes(fx.market.data)], ...fx.positions.map((p) => [p.pubkey, b64ToBytes(p.data)] as [string, Uint8Array])]);
  const owners = opts.owners ?? { [fx.positions[0].owner]: [fx.positions[0].pubkey], [fx.positions[1].owner]: [fx.positions[1].pubkey] };
  const io: GmtradeIo = {
    nowSec: () => fx.nowSec,
    async gpa(program, filters, slice) {
      calls.gpa.push([program, filters, slice]);
      if (opts.failGpa) throw new Error(opts.failGpa);
      const owner = (filters[2] as { memcmp: { bytes: string } }).memcmp.bytes;
      return (owners[owner] ?? []).map((k) => ({ pubkey: k, data: byKey.get(k)!.subarray(slice.offset, slice.offset + slice.length) }));
    },
    async gma(keys) {
      calls.gma.push(keys);
      return keys.map((k) => byKey.get(k) ?? null);
    },
    async prices(mints) {
      calls.prices.push(mints);
      return opts.prices ?? prices;
    },
  };
  return { io, calls };
}

describe("GMTrade loader", () => {
  it("lists once per 5 min, reads every refresh, keeps data and reports errors per wallet", async () => {
    let t = 1_000_000;
    const { io, calls } = fakeIo({ owners: { [W]: [] , [W2]: [] } });
    const l = new GmtradeLoader({ io, now: () => t });
    l.setWallets([W, W2]);
    await l.settle();
    expect(calls.gpa.length).toBe(2);
    expect(l.get(W).data?.positions).toEqual([]);
    t += 20_000;
    await l.refresh();
    expect(calls.gpa.length).toBe(2);
    t += 5 * 60_000;
    await l.refresh();
    expect(calls.gpa.length).toBe(4);
  });
  it("a rate-limited first listing stays loading (no error, no data); the next wallets wait", async () => {
    const { io, calls } = fakeIo({ failGpa: "HTTP 429" });
    const l = new GmtradeLoader({ io, now: () => 1_000_000 });
    l.setWallets([W, W2]);
    await l.settle();
    expect(calls.gpa.length).toBe(1);
    expect(l.get(W).inflight).toBeFalsy();
    expect(l.get(W).error).toBeUndefined();
    expect(l.get(W).data).toBeUndefined();
  });
});

// ---- cockpit integration: rows, what-if, alerts, links, worker ---------------------------------------------------
import { gmtradeRow, gmtradeRows, gmtradeWatched, gmtradeWhatIf } from "../lib/gmtrade/rows";
import { evaluate } from "@kroklabs/core/risk-core/whatIf";
import { stepTiers } from "../lib/alerts/tiers";
import { alertLink, highlightCard, isPositionId, parseAlertParams, venueOfPosition } from "../lib/alerts/deeplink";
import { readWatched, statusText } from "../lib/alerts/readWallet";
import type { GmtradeWallet } from "@kroklabs/core/gmtrade/wallet";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement as h } from "react";
import PositionsTable from "../components/cockpit/PositionsTable";

describe("GMTrade in the cockpit", () => {
  const nowSec = fx.nowSec;
  const long = positionRow(positions[0], market, prices, nowSec, null);
  const far = positionRow({ ...positions[0], collateralAmount: positions[0].sizeInUsd / 10n ** 14n }, market, prices, nowSec, null);
  const wallet: GmtradeWallet = { positions: [long, far], listedAt: 1 };

  it("rows: venue gmtrade, ids scoped by wallet, unverified; a far row keeps its distance but is never Safe", () => {
    const rows = gmtradeRows(W, { data: wallet, at: Date.now() }, Date.now());
    expect(rows.map((r) => r.id)).toEqual([`${W}|gmt:${long.pubkey}`, `${W}|gmt:${far.pubkey}`]);
    expect(rows.every((r) => r.venue === "gmtrade" && r.unverified)).toBe(true);
    expect(rows[1]).toMatchObject({ state: "unknown", riskUnverified: true });
    expect(rows[1].distance! > 0.1).toBe(true);
    expect(rows[0].account).toBe("USDC · USDC-USDC pool");
  });
  it("a wallet whose reads keep failing shows its rows as Unknown, and alerts keep their state", () => {
    const rows = gmtradeRows(W, { data: wallet, at: Date.now() - 120_000, error: "HTTP 502" }, Date.now());
    expect(rows.every((r) => r.state === "unknown" && !r.riskUnverified)).toBe(true);
    expect(rows.map((r) => gmtradeWatched(r).distance)).toEqual([null, null]);
  });
  it("alerts: labelled unverified, stable id, fire below the line and recover through an unverified (far) state", () => {
    const near = gmtradeRow(W, { ...long, distance: 0.03, state: "risk", riskUnverified: false }, false);
    const back = gmtradeRow(W, { ...long, distance: 0.3, state: "unknown", riskUnverified: true }, false);
    const a = stepTiers([gmtradeWatched(near)], 0.05, {}, 0);
    expect(a.events).toEqual([{ id: near.id, label: "GMTrade SOL/USD long (unverified)", kind: "below", tier: "watch", distance: 0.03, line: 0.05 }]);
    const b = stepTiers([gmtradeWatched(back)], 0.05, a.next, 1);
    expect(b.events.map((e) => e.kind)).toEqual(["recovered"]);
    const liq = gmtradeWatched(gmtradeRow(W, { ...long, distance: -0.001, state: "liquidated" }, false));
    expect(liq).toMatchObject({ liquidated: true, distance: null });
  });
  it("what-if: margin buffer is 0 at the liquidation price and the position is never Safe", () => {
    const [p] = gmtradeWhatIf(W, { positions: [long], listedAt: 1 });
    const at = evaluate(p, p.liq! / p.mark - 1);
    expect(Math.abs(at.bufferUsd)).toBeLessThan(p.sizeUsd * 1e-9); // the what-if runs on the liquidation-side price
    const fp = gmtradeWhatIf(W, { positions: [far], listedAt: 1 })[0];
    expect(evaluate(fp, 0).state).toBe("unknown");
    expect(evaluate(p, (p.side === "long" ? -1 : 1) * 0.5).state).toBe("liquidated");
  });
  it("alert links: gmt:<position> ids are accepted, never with act=add, and point at the GMTrade card", () => {
    const id = `gmt:${long.pubkey}`;
    expect(isPositionId(id)).toBe(true);
    expect(alertLink("https://example.org", W, id)).toBe(`https://example.org/w/${W}?pos=${encodeURIComponent(id)}`);
    expect(parseAlertParams(`?pos=${id}&act=add`)).toEqual({ pos: id, add: false });
    expect(venueOfPosition(id)).toBe("gmtrade");
    expect(highlightCard(["closest", "gmt"], "gmtrade")).toBe("gmt");
    expect(highlightCard(["closest", "jup"], "gmtrade")).toBeNull();
  });
  it("the positions table labels unverified rows and offers no add-collateral", () => {
    const rows = gmtradeRows(W, { data: wallet, at: Date.now() }, Date.now());
    const html = renderToStaticMarkup(h(PositionsTable, { rows, onAddCollateral: () => {}, canAdd: () => true }));
    expect(html).toContain("Unverified");
    expect(html).not.toContain("Add collateral");
    expect(html).not.toContain(">Safe<");
  });
  it("Telegram worker: GMTrade items with the same ids, a failure is 'could not read', never 'no positions'", async () => {
    const base = { jupiter: async () => ({ positions: [] }) as never, marks: async () => ({}), phoenix: async () => null };
    const r = await readWatched(W, { ...base, gmtrade: async () => wallet });
    expect(r.items.map((i) => i.id)).toEqual([`gmt:${long.pubkey}`, `gmt:${far.pubkey}`]);
    expect(r.items[0].label).toMatch(/^GMTrade .*\(unverified\)$/);
    const s = await statusText(W, { ...base, gmtrade: async () => { throw new Error("HTTP 502"); } });
    expect(s).toMatch(/could not read GMTrade: HTTP 502/);
    expect(s).not.toMatch(/no open/);
  });
});


import { gmtradeBatch, DISCOVERY_TTL_MS as GMT_TTL } from "../lib/alerts/gmtradeBatch";
import type { Store } from "../lib/alerts/telegram";
const mapStore = (): Store & { m: Map<string, string> } => {
  const m = new Map<string, string>();
  return {
    m,
    get: async (k) => m.get(k) ?? null,
    set: async (k, v) => (m.set(k, v), true),
    del: async (k) => void m.delete(k),
    sadd: async () => {},
    srem: async () => {},
    smembers: async () => [],
  };
};

describe("GMTrade for the Telegram worker (batched, listings cached in the store)", () => {
  const owners = fx.positions.map((p) => p.owner);
  it("lists each wallet once per TTL, reads all wallets in one batch, reuses the cached listings", async () => {
    const store = mapStore();
    const { io, calls } = fakeIo();
    let t = 1_000_000;
    const b = gmtradeBatch(store, io, () => t);
    await b.prefetch(owners, t + 30_000);
    expect(calls.gpa.length).toBe(2);
    expect(calls.gma.length).toBe(2); // positions, then their market (a fresh cache per run)
    expect(calls.prices.length).toBe(1);
    expect((await b.gmtrade(owners[0])).positions).toHaveLength(1);
    expect([...store.m.keys()].sort()).toEqual(owners.map((o) => `gmt:disc:${o}`).sort());
    t += 60_000;
    await b.prefetch(owners, t + 30_000);
    expect(calls.gpa.length).toBe(2); // cached listing reused
    expect(b.stats).toMatchObject({ discovered: 0, reused: 2, notListed: 0 });
    t += GMT_TTL;
    await b.prefetch(owners, t + 30_000);
    expect(calls.gpa.length).toBe(4);
  });
  it("after a rate limit no new listing starts; an unlisted wallet is an error, never 'no positions'", async () => {
    const store = mapStore();
    const { io, calls } = fakeIo({ failGpa: "getProgramAccounts: HTTP 429" });
    const b = gmtradeBatch(store, io, () => 1);
    await b.prefetch([W, W2, ...owners], 30_000);
    expect(calls.gpa.length).toBeLessThanOrEqual(4); // at most one per concurrent worker, then stop
    expect(b.stats.rateLimited).toBe(true);
    await expect(b.gmtrade(W)).rejects.toThrow(/not listed/);
  });
});

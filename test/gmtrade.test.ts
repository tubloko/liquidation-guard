// GMTrade: decoders on real account bytes (owners replaced by synthetic keys), the liquidation rule against 14 real
// liquidations, the wallet read (discovery shape, batching, fail-closed states) and the loader. docs/gmtrade.md.
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { b64ToBytes } from "../lib/jupiter/bytes";
import { GMTRADE_PROGRAM, GMTRADE_STORE, POSITION_DISC_B58, POSITION_SIZE, POSITION_SIZE_SLICE, USD_UNIT } from "../lib/gmtrade/constants";
import { decodeMarket, decodePosition, type GmPosition } from "../lib/gmtrade/layout";
import { borrowRatePerSecond, fundingRate, isLiquidatable, minCollateralUsd, pendingFees, poolValue, pricePnl, valuate, type Prices, type TokenPrice } from "../lib/gmtrade/math";
import { fetchPrices, parsePrices, pricesQuery } from "../lib/gmtrade/prices";
import { discover, discoveryFilters, marketPda, newReadCache, positionRow, readWallets, type GmtradeIo } from "../lib/gmtrade/wallet";
import { GmtradeLoader } from "../lib/gmtrade/loader";
import { syntheticKey } from "./synthetic";

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures/gmtrade");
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

describe("GMTrade decoders (real bytes, synthetic owners)", () => {
  it("market: name, store, tokens, PDA and liquidation config", () => {
    expect(market.name).toBe("SOL/USD[USDC-USDC]");
    expect(market.store).toBe(GMTRADE_STORE);
    expect(marketPda(market.marketToken)).toBe(fx.market.pubkey);
    expect(market.longToken).toBe(market.shortToken); // a "pure" market: one collateral token
    expect(market.pools.primary.pure).toBe(true);
    expect(Number(market.cfg.minCollateralFactorForLiquidation) / 1e20).toBeCloseTo(0.002, 12);
    expect(market.cfg.minCollateralValue).toBe(USD_UNIT); // $1
    expect(market.cfg.maxPositionImpactFactorForLiquidations).toBe(0n);
    expect(market.clocks.borrowing).toBeGreaterThan(1.79e9);
  });
  it("positions: side from kind, owner bytes are the synthetic key, the market's token", () => {
    expect(positions.map((p) => p.side)).toEqual(["long", "short"]);
    positions.forEach((p, i) => {
      expect(p.owner).toBe(fx.positions[i].owner);
      expect(p.owner).toBe(syntheticKey(`gmtrade/owner-${fx.positions[i].label}`));
      expect(p.store).toBe(GMTRADE_STORE);
      expect(p.marketToken).toBe(market.marketToken);
      expect(p.sizeInUsd > 0n).toBe(true);
    });
  });
  it("refuses other accounts", () => {
    expect(() => decodePosition("x", new Uint8Array(POSITION_SIZE))).toThrow(/Position/);
    expect(() => decodeMarket("x", b64ToBytes(fx.positions[0].data))).toThrow(/Market/);
  });
  it("pure pools keep both halves in one entry: the per-collateral value is half", () => {
    expect(poolValue({ pure: true, long: 10n, short: 0n }, true)).toBe(5n);
    expect(poolValue({ pure: false, long: 10n, short: 4n }, false)).toBe(4n);
  });
});

describe("GMTrade liquidation rule", () => {
  const nowSec = fx.nowSec;
  const idx = prices[market.indexToken], col = prices[market.longToken];
  it("the liquidation price is where remaining collateral meets the threshold (fixture positions)", () => {
    for (const p of positions) {
      const v = valuate(p, market, idx, col, nowSec, null);
      expect(v.liqPrice).not.toBeNull();
      const raw = (x: number) => BigInt(Math.round((x * 1e20) / 10 ** idx.decimals));
      const at = (x: number): TokenPrice => ({ ...idx, min: raw(x), max: raw(x) });
      const fees = pendingFees(p, market, col, nowSec, null);
      const worse = p.side === "long" ? v.liqPrice! * 0.9999 : v.liqPrice! * 1.0001;
      const better = p.side === "long" ? v.liqPrice! * 1.0001 : v.liqPrice! * 0.9999;
      expect(isLiquidatable(p, market, at(worse), col, fees)).toBe(true);
      expect(isLiquidatable(p, market, at(better), col, fees)).toBe(false);
      expect(v.thresholdUsd).toBeCloseTo(Number(minCollateralUsd(p, market, true)) / 1e20, 9);
    }
  });
  it("closed market: the market-closed factor replaces the liquidation factor when it is set", () => {
    const m2 = { ...market, cfg: { ...market.cfg, marketClosedMinCollateralFactorForLiquidation: USD_UNIT / 100n } };
    const p = positions[0];
    expect(minCollateralUsd(p, m2, false)).toBe(p.sizeInUsd / 100n);
    expect(minCollateralUsd(p, m2, true)).toBe(minCollateralUsd(p, market, true));
  });

  type Liq = {
    market: string; side: "long" | "short";
    before: { sizeInUsd: string; sizeInTokens: string; collateralAmount: string };
    prices: { indexMin: string; indexMax: string; collateralMin: string };
    pnl: string;
    fees: { borrowingAmount: string; fundingAmount: string; orderAmount: string };
    config: { minCollateralValue: string; minCollateralFactorForLiquidation: string; orderFeeFactorForPositiveImpact: string; orderFeeFactorForNegativeImpact: string };
  };
  const liqs = (JSON.parse(fs.readFileSync(path.join(FIX, "liquidations.json"), "utf8")) as { liquidations: Liq[] }).liquidations;
  const B = (s: string) => BigInt(s);
  const pos = (l: Liq): GmPosition => ({
    pubkey: "", store: "", owner: "", marketToken: "", collateralToken: "", side: l.side, increasedAt: 0, decreasedAt: 0,
    sizeInUsd: B(l.before.sizeInUsd), sizeInTokens: B(l.before.sizeInTokens), collateralAmount: B(l.before.collateralAmount), borrowingFactor: 0n, fundingFeeAmountPerSize: 0n,
  });
  const threshold = (l: Liq) => {
    const f = (B(l.before.sizeInUsd) * B(l.config.minCollateralFactorForLiquidation)) / USD_UNIT;
    return f > B(l.config.minCollateralValue) ? f : B(l.config.minCollateralValue);
  };

  it(`price PnL equals the program's own PnL in all ${liqs.length} liquidation events`, () => {
    for (const l of liqs) expect(pricePnl(pos(l), { min: B(l.prices.indexMin), max: B(l.prices.indexMax) }), l.market).toBe(BigInt.asIntN(128, B(l.pnl)));
  });
  it("every liquidated position was below max(min collateral, size x factor) once the close fee is counted, and not all without it", () => {
    let aboveWithoutClose = 0;
    for (const l of liqs) {
      const cp = B(l.prices.collateralMin);
      const rem = B(l.before.collateralAmount) * cp + pricePnl(pos(l), { min: B(l.prices.indexMin), max: B(l.prices.indexMax) }) - (B(l.fees.borrowingAmount) + B(l.fees.fundingAmount)) * cp;
      expect(rem - B(l.fees.orderAmount) * cp < threshold(l), l.market).toBe(true);
      if (rem >= threshold(l)) aboveWithoutClose++;
    }
    expect(aboveWithoutClose).toBeGreaterThan(0); // the close fee is part of the rule (docs/gmtrade.md)
  });
  it("each one executed at or past the liquidation price computed with the higher (negative-impact) close fee", () => {
    for (const l of liqs) {
      const size = B(l.before.sizeInUsd), cp = B(l.prices.collateralMin);
      const K = threshold(l) + (B(l.fees.borrowingAmount) + B(l.fees.fundingAmount)) * cp + (size * B(l.config.orderFeeFactorForNegativeImpact)) / USD_UNIT;
      const coll = B(l.before.collateralAmount) * cp, tokens = B(l.before.sizeInTokens);
      if (l.side === "long") expect(Number(B(l.prices.indexMin)), l.market).toBeLessThanOrEqual(Number(K + size - coll) / Number(tokens));
      else expect(Number(B(l.prices.indexMax)), l.market).toBeGreaterThanOrEqual(Number(coll + size - K) / Number(tokens));
    }
  });
});

describe("GMTrade rows: never Safe while unverified, Unknown without fresh prices", () => {
  it("a far position is Unknown (unverified), not Safe; distance and liquidation price are still shown", () => {
    const p = positions[0];
    const far = { ...p, collateralAmount: p.sizeInUsd / 10n ** 14n }; // ~1x leverage in USDC (6 decimals)
    const r = positionRow(far, market, prices, fx.nowSec, null);
    expect(r.state).toBe("unknown");
    expect(r.riskUnverified).toBe(true);
    expect(r.distance! > 0.1).toBe(true);
  });
  it("a stale price makes the row Unknown without the unverified flag (alerts keep their state)", () => {
    const r = positionRow(positions[0], market, prices, fx.nowSec + 3600, null);
    expect(r.state).toBe("unknown");
    expect(r.riskUnverified).toBe(false);
  });
  it("no price: Unknown, no numbers invented", () => {
    const r = positionRow(positions[0], market, {}, fx.nowSec, null);
    expect(r).toMatchObject({ state: "unknown", liquidationPrice: null, distance: null, pnlUsd: null });
  });
  it("a position past its threshold is Liquidated (shown and alerted)", () => {
    const p = positions[0];
    const r = positionRow({ ...p, collateralAmount: 1n }, market, prices, fx.nowSec, null);
    expect(r.state).toBe("liquidated");
  });
});

describe("GMTrade prices (keeper API)", () => {
  it("the query carries the store and token mints only", () => {
    const q = pricesQuery(["EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"]);
    expect(q).toContain(GMTRADE_STORE);
    expect(q).toContain("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
    expect(q).not.toMatch(/user|owner|position/);
  });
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
  it("drops malformed prices", () => {
    const ok = { pubkey: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", price: { ts: 1, min: "100", max: "101", isOpen: true }, meta: { name: "USDC", decimals: 6 } };
    const p = parsePrices({ data: { tokens: [ok, { ...ok, pubkey: "So11111111111111111111111111111111111111112", price: { ...ok.price, min: "-1" } }, { ...ok, pubkey: "bad", price: null }] } });
    expect(Object.keys(p)).toEqual([ok.pubkey]);
    expect(() => parsePrices({ errors: [] })).toThrow();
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

describe("GMTrade wallet read", () => {
  const long = fx.positions[0];
  it("discovery: one getProgramAccounts with the exact allow-listed shape and a 16-byte size slice", async () => {
    const { io, calls } = fakeIo();
    const d = await discover(long.owner, io);
    expect(d.positions).toEqual([long.pubkey]);
    expect(calls.gpa[0]).toEqual([GMTRADE_PROGRAM, [{ dataSize: 680 }, { memcmp: { offset: 0, bytes: POSITION_DISC_B58 } }, { memcmp: { offset: 56, bytes: long.owner } }], POSITION_SIZE_SLICE]);
    expect(discoveryFilters(long.owner)).toEqual(calls.gpa[0][1]);
  });
  it("read: positions + market in one getMultipleAccounts once the market is known, one price request with mints only", async () => {
    const { io, calls } = fakeIo();
    const cache = newReadCache();
    const entries = await Promise.all(fx.positions.map(async (p) => ({ owner: p.owner, discovery: await discover(p.owner, io) })));
    const r1 = await readWallets(entries, io, cache);
    expect(calls.gma.length).toBe(2); // first read: the market is learnt from the positions
    expect(r1.wallets[long.owner].positions.map((p) => p.id)).toEqual([`gmt:${long.pubkey}`]);
    await readWallets(entries, io, cache);
    expect(calls.gma.length).toBe(3);
    expect(calls.gma[2].sort()).toEqual([...fx.positions.map((p) => p.pubkey), fx.market.pubkey].sort());
    for (const m of calls.prices.flat()) expect(fx.positions.some((p) => p.owner === m || p.pubkey === m)).toBe(false); // io.prices: mints only
    for (const p of Object.values(r1.wallets).flatMap((w) => w.positions)) expect(p.state).not.toBe("safe");
  });
  it("a wallet whose listing fails is an error, never an empty list; a rate limit is still loading", async () => {
    const { io } = fakeIo({ failGpa: "getProgramAccounts: HTTP 502" });
    const r = await readWallets([{ owner: W, discovery: await discover(W, io) }], io);
    expect(r.wallets[W].failed).toMatch(/502/);
    const lim = fakeIo({ failGpa: "getProgramAccounts: HTTP 429" });
    const r2 = await readWallets([{ owner: W, discovery: await discover(W, lim.io) }], lim.io);
    expect(r2.wallets[W]).toMatchObject({ pending: true, positions: [] });
  });
});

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
import { evaluate } from "../lib/risk-core/whatIf";
import { stepTiers } from "../lib/alerts/tiers";
import { alertLink, highlightCard, isPositionId, parseAlertParams, venueOfPosition } from "../lib/alerts/deeplink";
import { readWatched, statusText } from "../lib/alerts/readWallet";
import type { GmtradeWallet } from "../lib/gmtrade/wallet";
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

describe("GMTrade: collateral in the index token (funding owed in that token moves with the price)", () => {
  const nowSec = fx.nowSec;
  const idx = prices[market.indexToken];
  // A short on the fixture market with SOL-priced collateral ("WSOL", 9 decimals) and a large unpaid funding fee.
  const wsol: TokenPrice = { ...idx, name: "WSOL", decimals: 9 };
  const short = positions[1];
  const sol = (usd: number) => BigInt(Math.round((usd / (Number(idx.min) / 1e11)) * 1e9)); // whole SOL -> raw, idx price per raw x1e20
  it("solves the rule with collateral and funding both scaled with the price; the rule flips exactly there", () => {
    const sizeUsd = 10_000;
    const pos = { ...short, sizeInUsd: 10_000n * USD_UNIT, sizeInTokens: sol(10_000), collateralAmount: sol(2_000) }; // 5x, entry = price
    const m2 = { ...market, pools: { ...market.pools, fundingAmountPerSize: { ...market.pools.fundingAmountPerSize, short: { pure: true, long: 2n * (short.fundingFeeAmountPerSize + (sol(sizeUsd * 0.05) * 10n ** 10n) / BigInt(Math.round(sizeUsd))), short: 0n } } } };
    const v = valuate(pos, m2, idx, wsol, nowSec, null);
    expect(v.linked).toBe(true);
    expect(v.fees.funding).toBeGreaterThan(sizeUsd * 0.04); // 500 USD owed in SOL
    expect(v.liqPrice).not.toBeNull();
    const fees = pendingFees(pos, m2, wsol, nowSec, null);
    const at = (x: number) => {
      const raw = BigInt(Math.round((x * 1e20) / 10 ** idx.decimals));
      return { i: { ...idx, min: raw, max: raw }, c: { ...wsol, min: (wsol.min * raw) / idx.max } };
    };
    for (const [x, liq] of [[v.liqPrice! * 1.0001, true], [v.liqPrice! * 0.9999, false]] as const) {
      const p = at(x);
      // remaining with the funding valued in tokens at the moved collateral price
      const f2 = { ...fees, funding: fees.fundingTokens * p.c.min, total: fees.borrow + fees.close + fees.fundingTokens * p.c.min };
      expect(isLiquidatable(pos, m2, p.i, p.c, f2), String(x)).toBe(liq);
    }
    // Holding the funding at its USD value instead would put the liquidation price far later (the bug this fixes).
    const usdHeld = (sizeUsd - v.thresholdUsd - v.fees.borrow - v.fees.close - v.fees.funding) / (v.tokens - v.collateralUsd / v.ref);
    expect(usdHeld === Infinity || usdHeld < 0 || usdHeld > v.liqPrice!).toBe(true);
  });
});

describe("GMTrade rates as of now (validated on chain, docs/gmtrade.md)", () => {
  const E = 10n ** 20n;
  const withOi = (l: bigint, sh: bigint, f: bigint, clock = fx.nowSec) => ({
    ...market,
    pools: { ...market.pools, openInterest: { long: { pure: true, long: l, short: 0n }, short: { pure: true, long: sh, short: 0n } } },
    fundingFactorPerSecond: f,
    clocks: { ...market.clocks, funding: clock },
  });
  const inc = Number(market.cfg.fundingFeeIncreaseFactorPerSecond) / 1e20, max = Number(market.cfg.fundingFeeMaxFactorPerSecond) / 1e20;
  it("adaptive funding: grows toward the larger side by imbalance x increase factor per second; the end rate is charged", () => {
    const m = withOi(600n * E, 400n * E, 0n, fx.nowSec - 1000); // longs larger: imbalance 0.2 > 0.04
    const r = fundingRate(m, fx.nowSec);
    expect(r.now).toBeCloseTo(0.2 * inc * 1000, 20);
    expect(r.avg).toBe(r.now);
  });
  it("a flipped imbalance moves the rate through zero toward the other side; |rate| <= max; one side empty = nothing accrues", () => {
    const f = BigInt(Math.round(max * 0.5 * 1e20));
    const r = fundingRate(withOi(100n * E, 900n * E, f, fx.nowSec - 10), fx.nowSec);
    expect(r.now).toBeLessThan(r.start);
    expect(fundingRate(withOi(900n * E, 100n * E, f, fx.nowSec - 1e9), fx.nowSec).now).toBeCloseTo(max, 20);
    expect(fundingRate(withOi(0n, 100n * E, f), fx.nowSec).avg).toBe(0);
  });
  it("borrow usage is not capped at 1 (observed above-optimal rates beyond the 100% value)", () => {
    const tight = { ...market, pools: { ...market.pools, primary: { ...market.pools.primary, long: market.pools.primary.long / 50n } } };
    const side = poolValue(market.pools.openInterest.long, true) > poolValue(market.pools.openInterest.short, true) ? "long" : "short";
    const r = borrowRatePerSecond(tight, side, prices)!;
    expect(r).toBeGreaterThan(Number(market.cfg.borrowingFeeAboveOptimal[side]) / 1e20);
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

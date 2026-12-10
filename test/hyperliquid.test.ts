// Hyperliquid (docs/hyperliquid.md): EVM addresses next to Solana ones, the Info API parsers, the row mapping (cross /
// isolated / HIP-3 / portfolio margin / no liquidation price), margin tiers and the liquidation cost, the account read
// (HIP-3 listing, fail closed), the loader, the weight limiter and the alert reads. Synthetic accounts and shaped
// answers only (no real wallet: test/noRealWallets.test.ts).
import { describe, expect, it } from "vitest";
import { chainOf, evmOnly, isEvmAddress, normalizeAddress, solanaOnly } from "../lib/address";
import { addWallets, parseWatchlist, splitAddresses } from "../lib/watchlist/store";
import { parseStartPayload, startPayload } from "../lib/alerts/payload";
import { alertLink, highlightCard, isPositionId, parseAlertParams, venueOfPosition } from "../lib/alerts/deeplink";
import { parseBeacon } from "../lib/metrics/shared";
import { DEFAULT_LINE, protocolOf, watchLine } from "../lib/alerts/tiers";
import { HlRateLimited, WeightLimiter, httpHlIo, parseClearinghouse, parseMeta, parsePerpDexs, parseSpot, tiersOf, type HlIo } from "../lib/hyperliquid/api";
import { readAccount, type HlWallet } from "../lib/hyperliquid/wallet";
import { HyperliquidLoader } from "../lib/hyperliquid/loader";
import { hyperliquidRow, hyperliquidRows, hyperliquidSummary, hyperliquidWatched, maintenanceMargin, marketOf, tradeUrl } from "../lib/hyperliquid/rows";
import { hyperliquidLiqCost, liqCostText } from "../lib/risk-core/liqCost";
import { readWatched, statusText, type ReadDeps } from "../lib/alerts/readWallet";
import { hyperliquidBatch } from "../lib/alerts/hyperliquidBatch";
import { incompleteNote } from "../lib/multi/venueState";
import type { Store } from "../lib/alerts/telegram";
import { syntheticKey } from "./synthetic";

const A = "0x" + "a1".repeat(20);
const B = "0x" + "b2".repeat(20);
const MIXED = "0x" + "A1".repeat(20);
const SOL = syntheticKey("hyperliquid/solana-wallet");

// ---- shaped Info API answers ---------------------------------------------------------------------------------------
const pos = (coin: string, szi: string, o: Partial<Record<string, unknown>> = {}) => ({
  type: "oneWay",
  position: {
    coin,
    szi,
    leverage: { type: "cross", value: 10 },
    entryPx: "100.0",
    positionValue: String(Math.abs(Number(szi)) * 110),
    unrealizedPnl: String(Number(szi) * 10),
    returnOnEquity: "0.1",
    liquidationPx: "80.0",
    marginUsed: "110.0",
    maxLeverage: 20,
    cumFunding: { allTime: "1.0", sinceOpen: "0.5", sinceChange: "0.1" },
    ...o,
  },
});
const ch = (positions: unknown[]) => ({
  marginSummary: { accountValue: "1000", totalNtlPos: "0", totalRawUsd: "0", totalMarginUsed: "0" },
  crossMarginSummary: { accountValue: "900", totalNtlPos: "0", totalRawUsd: "0", totalMarginUsed: "0" },
  crossMaintenanceMarginUsed: "50",
  withdrawable: "0",
  assetPositions: positions,
  time: 1_796_850_000_000,
});
const META = [
  {
    universe: [
      { name: "BTC", szDecimals: 5, maxLeverage: 40, marginTableId: 56 },
      { name: "ETH", szDecimals: 4, maxLeverage: 25, marginTableId: 25 },
    ],
    marginTables: [[56, { description: "tiered", marginTiers: [{ lowerBound: "0.0", maxLeverage: 40 }, { lowerBound: "150000000.0", maxLeverage: 20 }] }]],
    collateralToken: 0,
  },
  [
    { funding: "0.0000125", oraclePx: "110.0", markPx: "110.0" },
    { funding: "-0.00001", oraclePx: "2000.0", markPx: "2001.0" },
  ],
];

/** A fake Info API: answers by request, counts every call. */
function fakeIo(answers: { ch?: Record<string, unknown>; dexes?: string[]; spot?: unknown; meta?: unknown; fail?: (b: Record<string, unknown>) => boolean } = {}) {
  const calls: Record<string, unknown>[] = [];
  const io: HlIo = {
    async info(body) {
      calls.push(body);
      if (answers.fail?.(body)) throw new Error("HTTP 500");
      if (body.type === "perpDexs") return [null, ...(answers.dexes ?? ["xyz", "flx"]).map((name) => ({ name, fullName: name }))];
      if (body.type === "spotClearinghouseState") return answers.spot ?? { balances: [] };
      if (body.type === "metaAndAssetCtxs") return answers.meta ?? META;
      if (body.type === "clearinghouseState") return answers.ch?.[(body.dex as string) ?? ""] ?? ch([]);
      throw new Error("unexpected " + body.type);
    },
  };
  return { io, calls };
}

describe("addresses: Solana and EVM side by side", () => {
  it("recognises both kinds; EVM is case-insensitive and kept lowercase", () => {
    expect(chainOf(SOL)).toBe("solana");
    expect(chainOf(A)).toBe("evm");
    expect(chainOf(MIXED)).toBe("evm");
    expect(normalizeAddress(` ${MIXED} `)).toBe(A);
    expect(normalizeAddress(SOL)).toBe(SOL); // base58 is case-sensitive: never changed
    expect(chainOf("0x" + "a1".repeat(19))).toBeNull();
    expect(chainOf("0x" + "g1".repeat(20))).toBeNull();
    expect(isEvmAddress(A)).toBe(true);
    expect(solanaOnly([SOL, A])).toEqual([SOL]);
    expect(evmOnly([SOL, A])).toEqual([A]);
  });
  it("the watchlist takes EVM accounts, dedupes them across letter case and stores them lowercase", () => {
    const s = splitAddresses(`${MIXED}, ${SOL}\n${A} nonsense`);
    expect(s.valid).toEqual([A, SOL]);
    expect(s.invalid).toEqual(["nonsense"]);
    const list = addWallets([], [MIXED, SOL, A], 1);
    expect(list.map((w) => w.address)).toEqual([A, SOL]);
    expect(parseWatchlist(JSON.stringify([{ address: MIXED, color: "#8fb0ff" }, { address: A }])).map((w) => w.address)).toEqual([A]);
  });
  it("Telegram start payloads carry an EVM account (lowercased on parse)", () => {
    expect(startPayload(A, null)).toBe(`${A}_a`);
    expect(startPayload(A, null).length).toBeLessThanOrEqual(64);
    expect(parseStartPayload(`${MIXED}_800`)).toEqual({ wallet: A, threshold: 0.08 });
    expect(parseStartPayload(`${A}_a`)).toEqual({ wallet: A, threshold: null });
    expect(parseStartPayload(`0x${"a1".repeat(19)}_a`)).toBeNull();
  });
  it("alert links and ids: hl:<market> and hl:<dex>:<market>, on an EVM wallet; act=add offers the add-margin sheet (2026-12-10)", () => {
    expect(isPositionId("hl:BTC")).toBe(true);
    expect(isPositionId("hl:xyz:NVDA")).toBe(true);
    expect(isPositionId("hl:kPEPE")).toBe(true);
    expect(isPositionId("hl:BTC/../x")).toBe(false);
    expect(alertLink("https://example.com", A, "hl:xyz:NVDA")).toBe(`https://example.com/w/${A}?pos=hl%3Axyz%3ANVDA&act=add`);
    expect(alertLink("https://example.com", MIXED, "hl:BTC")).toBeNull(); // the worker always holds the lowercase form
    expect(parseAlertParams("?pos=hl:BTC&act=add")).toEqual({ pos: "hl:BTC", add: true });
    expect(venueOfPosition("hl:BTC")).toBe("hyperliquid");
    expect(highlightCard(["closest", "hl"], "hyperliquid")).toBe("hl");
    expect(protocolOf(`${A}|hl:BTC`)).toBe("hyperliquid");
    expect(watchLine("hl:BTC", null)).toBe(DEFAULT_LINE.hyperliquid);
  });
  it("usage beacons accept a lowercase EVM account and the hyperliquid venue", () => {
    expect(parseBeacon({ e: "wallets", w: [{ a: A, v: ["hyperliquid"] }] })).toEqual({ e: "wallets", w: [{ a: A, v: ["hyperliquid"] }] });
    expect(parseBeacon({ e: "wallets", w: [{ a: MIXED }] })).toBeNull();
  });
});

describe("Info API parsers", () => {
  it("clearinghouseState: positions with their margin mode; a null liquidationPx stays null; size 0 is skipped", () => {
    const s = parseClearinghouse(ch([pos("BTC", "-2.5", { liquidationPx: null }), pos("ETH", "0.0"), pos("xyz:NVDA", "3", { leverage: { type: "isolated", value: 5, rawUsd: "-100" } })]), "xyz");
    expect(s.positions.map((p) => [p.coin, p.szi, p.marginMode, p.liquidationPx])).toEqual([
      ["BTC", -2.5, "cross", null],
      ["xyz:NVDA", 3, "isolated", 80],
    ]);
    expect(s.crossAccountValue).toBe(900);
    expect(s.crossMaintenanceMarginUsed).toBe(50);
    expect(s.positions[0].fundingSinceOpen).toBe(0.5);
  });
  it("fails on anything malformed instead of reading it as zero", () => {
    expect(() => parseClearinghouse(ch([pos("BTC", "x")]), "")).toThrow(/szi/);
    expect(() => parseClearinghouse(ch([pos("B TC", "1")]), "")).toThrow(/coin/);
    expect(() => parseClearinghouse(ch([pos("BTC", "1", { leverage: { type: "portfolio", value: 1 } })]), "")).toThrow(/margin mode/);
    expect(() => parseClearinghouse({ assetPositions: [] }, "")).toThrow();
  });
  it("metaAndAssetCtxs: funding, oracle price and margin tiers per market; table ids below 50 are a single tier", () => {
    const m = parseMeta(META, "");
    expect(m.assets.BTC.tiers).toEqual([{ lowerBound: 0, maxLeverage: 40 }, { lowerBound: 150_000_000, maxLeverage: 20 }]);
    expect(m.assets.ETH.tiers).toEqual([{ lowerBound: 0, maxLeverage: 25 }]);
    expect(m.assets.BTC.funding).toBe(0.0000125);
    expect(m.assets.ETH.oraclePx).toBe(2000);
    expect(tiersOf(undefined, 7, new Map())).toEqual([{ lowerBound: 0, maxLeverage: 7 }]);
  });
  it("perpDexs lists the HIP-3 dexs (null = the first dex); spot tells portfolio margin apart", () => {
    expect(parsePerpDexs([null, { name: "xyz" }, { name: "flx" }, { name: "Bad Name" }])).toEqual(["xyz", "flx"]);
    expect(parseSpot({ balances: [] })).toEqual({ portfolioMargin: false, portfolioMarginRatio: null });
    expect(parseSpot({ balances: [], portfolioMarginEnabled: true, portfolioMarginRatio: "0.0624" })).toEqual({ portfolioMargin: true, portfolioMarginRatio: 0.0624 });
  });
});

describe("rows: cross / isolated distance, HIP-3, portfolio margin, no liquidation price", () => {
  const asset = parseMeta(META, "").assets;
  const read = (raw: unknown, dex = "") => parseClearinghouse(ch([raw]), dex).positions.map((p) => ({ ...p, asset: asset[p.coin] ?? null }))[0];
  const plain = { spot: { portfolioMargin: false, portfolioMarginRatio: null } };

  it("a cross long: mark = positionValue / size, distance on the mark to Hyperliquid's own liquidation price", () => {
    const r = hyperliquidRow(A, read(pos("BTC", "2", { positionValue: "220", liquidationPx: "99" })), plain, false);
    expect(r.id).toBe(`${A}|hl:BTC`);
    expect(r.venueId).toBe("hl:BTC");
    expect(r.markPrice).toBe(110);
    expect(r.distance).toBeCloseTo((110 - 99) / 110, 12); // 10% = the Watch level boundary
    expect(r.state).toBe("safe");
    expect(r.collateralUsd).toBeNull(); // cross: account margin
    expect(r.account).toBe("cross 10x");
    expect(r.venueLink).toBe("https://app.hyperliquid.xyz/trade/BTC");
    expect(r.notes.join(" ")).toMatch(/other positions stay/);
  });
  it("an isolated short: the position's own margin, distance (liq − mark) / mark, risk below 10%", () => {
    const r = hyperliquidRow(A, read(pos("ETH", "-1", { positionValue: "2000", liquidationPx: "2100", marginUsed: "150", leverage: { type: "isolated", value: 15, rawUsd: "2150" } })), plain, false);
    expect(r.side).toBe("short");
    expect(r.distance).toBeCloseTo(0.05, 12);
    expect(r.state).toBe("risk");
    expect(r.collateralUsd).toBe(150);
    expect(r.account).toBe("isolated 15x");
    // Burn / h = szi x oracle x funding: a short receives when funding is positive... here funding is negative: it pays.
    expect(r.burnPerHourUsd).toBeCloseTo(-1 * 2000 * -0.00001, 12);
    expect(r.burnMethod).toBe("funding-now");
  });
  it("a long past its liquidation price reads Liquidated; a long's burn is + when funding is positive", () => {
    const r = hyperliquidRow(A, read(pos("BTC", "1", { positionValue: "110", liquidationPx: "115" })), plain, false);
    expect(r.state).toBe("liquidated");
    expect(r.burnPerHourUsd).toBeCloseTo(1 * 110 * 0.0000125, 12);
  });
  it("no liquidation price: Safe with no distance (no price of this market alone liquidates it)", () => {
    const r = hyperliquidRow(A, read(pos("BTC", "1", { liquidationPx: null })), plain, false);
    expect(r.liquidationPrice).toBeNull();
    expect(r.distance).toBeNull();
    expect(r.state).toBe("safe");
    expect(r.liqCost).toBeNull();
  });
  it("HIP-3: the market without its dex prefix, the dex in the account line, the dex prefix kept in the id and link", () => {
    const r = hyperliquidRow(A, read(pos("xyz:NVDA", "3"), "xyz"), plain, false);
    expect(r.market).toBe("NVDA");
    expect(r.account).toBe("xyz · cross 10x");
    expect(r.venueId).toBe("hl:xyz:NVDA");
    expect(r.venueLink).toBe(tradeUrl("xyz:NVDA"));
    expect(r.burnPerHourUsd).toBeNull(); // no market data for this dex in the fake: "—", not 0
    expect(marketOf("BTC")).toBe("BTC");
  });
  it("portfolio margin: never Safe (Unverified), Watch and worse kept, the distance still alerts", () => {
    const pm = { spot: { portfolioMargin: true, portfolioMarginRatio: 0.06 } };
    const safe = hyperliquidRow(A, read(pos("BTC", "1", { positionValue: "110", liquidationPx: "50" })), pm, false);
    expect(safe.state).toBe("unknown");
    expect(safe.riskUnverified).toBe(true);
    expect(safe.unverified).toBe(true);
    expect(safe.notes.join(" ")).toMatch(/ratio now 6\.0%/);
    expect(hyperliquidWatched(safe)).toMatchObject({ distance: safe.distance, unknown: false });
    const risk = hyperliquidRow(A, read(pos("BTC", "1", { positionValue: "110", liquidationPx: "105" })), pm, false);
    expect(risk.state).toBe("risk");
    expect(risk.riskUnverified).toBe(false);
  });
  it("a stale read keeps its numbers but shows Unknown, and alerts keep their state", () => {
    const r = hyperliquidRow(A, read(pos("BTC", "1", { liquidationPx: "50" })), plain, true);
    expect(r.state).toBe("unknown");
    expect(hyperliquidWatched(r)).toMatchObject({ distance: null, unknown: true });
    const rows = hyperliquidRows(A, { data: { address: A, positions: [read(pos("BTC", "1"))], spot: null, dexes: [] }, at: 0, error: "HTTP 500" }, 120_000);
    expect(rows[0].state).toBe("unknown");
  });
  it("alert items: label, detail and price line", () => {
    const r = hyperliquidRow(A, read(pos("xyz:NVDA", "-3", { positionValue: "330", liquidationPx: "120" }), "xyz"), plain, false);
    expect(hyperliquidWatched(r, r.venueId)).toMatchObject({ id: "hl:xyz:NVDA", label: "Hyperliquid xyz:NVDA short", detail: "liquidates at $120.00", price: { asset: "NVDA", mark: 110, liq: 120 } });
  });
  it("per-wallet summary: queued → loading → ready, error without data, closest and burn", () => {
    expect(hyperliquidSummary(undefined, [], 0).load).toBe("queued");
    expect(hyperliquidSummary({ inflight: true }, [], 0).load).toBe("loading");
    expect(hyperliquidSummary({ error: "x" }, [], 0)).toMatchObject({ load: "error", positions: undefined });
    const rows = [hyperliquidRow(A, read(pos("BTC", "2", { positionValue: "220", liquidationPx: "99" })), plain, false)];
    expect(hyperliquidSummary({ data: { address: A, positions: [], spot: null, dexes: [] }, at: 5 }, rows, 10)).toMatchObject({ load: "ready", positions: 1, sizeUsd: 220, updatedAt: 5 });
    expect(hyperliquidSummary({ data: { address: A, positions: [], spot: null, dexes: [] }, at: 5 }, rows, 10).closest).toBeCloseTo(0.1, 12);
  });
  it("the closest / summary note names Hyperliquid when its read failed", () => {
    expect(incompleteNote({ jupiter: { state: "ready" }, phoenix: { state: "ready" }, hyperliquid: { state: "error", error: "HTTP 500" } })).toBe("May be missing positions. Hyperliquid could not be read.");
  });
});

describe("margin tiers and the liquidation cost", () => {
  const BTC = [{ lowerBound: 0, maxLeverage: 40 }, { lowerBound: 150_000_000, maxLeverage: 20 }];
  it("maintenance margin is continuous across tiers (docs example: $200M of BTC → $3.125M)", () => {
    expect(maintenanceMargin(200_000_000, BTC).mm).toBeCloseTo(3_125_000, 6);
    expect(maintenanceMargin(100_000, BTC)).toEqual({ mm: 1250, rate: 0.0125 });
    const below = maintenanceMargin(150_000_000 - 1, BTC).mm, above = maintenanceMargin(150_000_000 + 1, BTC).mm;
    expect(above - below).toBeLessThan(1);
  });
  it("book first, no fee; up to the maintenance margin if the backstop takes it; 20% at a time above $100k", () => {
    const small = hyperliquidLiqCost({ sizeUsd: 50_000, maintenanceUsd: 625, cross: false });
    expect(small).toMatchObject({ venue: "hyperliquid", partial: false, upTo: true, liquidatedValueUsd: 50_000, penaltyUsd: 625 });
    expect(liqCostText(small)).toBe("up to $625 penalty · whole $50k position closed");
    const big = hyperliquidLiqCost({ sizeUsd: 1_000_000, maintenanceUsd: 12_500, cross: true });
    expect(big).toMatchObject({ partial: true, liquidatedValueUsd: 200_000 });
    expect(liqCostText(big)).toBe("up to $13k penalty · $200k (20%) closed at a time");
    expect(big.note).toMatch(/every cross position/);
    expect(hyperliquidLiqCost({ sizeUsd: 1, maintenanceUsd: null, cross: true }).penaltyUsd).toBeNull();
  });
  it("a row's cost is valued at the liquidation price", () => {
    const p = parseClearinghouse(ch([pos("BTC", "1000", { positionValue: "110000", liquidationPx: "100" })]), "").positions[0];
    const r = hyperliquidRow(A, { ...p, asset: parseMeta(META, "").assets.BTC }, { spot: null }, false);
    expect(r.liqCost).toMatchObject({ totalUsd: 100_000, penaltyUsd: 1250, partial: false });
  });
});

describe("account read (first dex + HIP-3 listing), fail closed", () => {
  it("a due listing reads every HIP-3 dex and remembers those with positions", async () => {
    const { io, calls } = fakeIo({ ch: { "": ch([pos("BTC", "1")]), xyz: ch([pos("xyz:NVDA", "2")]) } });
    const r = await readAccount(A, io, { allDexes: ["xyz", "flx"], discovery: undefined, discover: true, spot: true }, 7);
    expect(calls.filter((c) => c.type === "clearinghouseState").map((c) => c.dex ?? "")).toEqual(["", "xyz", "flx"]);
    expect(r.wallet.positions.map((p) => p.coin)).toEqual(["BTC", "xyz:NVDA"]);
    expect(r.discovery).toEqual({ at: 7, dexes: ["xyz"] });
  });
  it("between listings only the first dex and the known HIP-3 dexs are read", async () => {
    const { io, calls } = fakeIo({ ch: { xyz: ch([pos("xyz:NVDA", "2")]) } });
    const r = await readAccount(A, io, { allDexes: ["xyz", "flx"], discovery: { at: 7, dexes: ["xyz"] }, discover: false, spot: false }, 99);
    expect(calls.map((c) => c.dex ?? "")).toEqual(["", "xyz"]);
    expect(r.discovery.at).toBe(7);
  });
  it("any request failing fails the whole read (never a partial 'no positions')", async () => {
    const { io } = fakeIo({ fail: (b) => b.dex === "flx" });
    await expect(readAccount(A, io, { allDexes: ["xyz", "flx"], discovery: undefined, discover: true, spot: false }, 1)).rejects.toThrow(/500/);
  });
});

describe("loader", () => {
  it("lists HIP-3 dexs once per 5 min (or on Retry), reads market data once per minute, keeps data on error", async () => {
    let t = 1_000_000;
    let failing = false;
    const { io, calls } = fakeIo({ ch: { "": ch([pos("BTC", "1")]), xyz: ch([pos("xyz:NVDA", "1")]) }, fail: (b) => failing && b.type === "clearinghouseState" });
    const l = new HyperliquidLoader({ io, now: () => t });
    l.setWallets([A]);
    await l.settle();
    const first = l.get(A);
    expect(first.data?.positions.map((p) => p.coin)).toEqual(["BTC", "xyz:NVDA"]);
    expect(first.data?.positions[0].asset?.funding).toBe(0.0000125);
    const n1 = calls.length;
    expect(calls.filter((c) => c.type === "perpDexs")).toHaveLength(1);
    t += 20_000;
    await l.refresh();
    const second = calls.slice(n1);
    expect(second.filter((c) => c.type === "clearinghouseState").map((c) => c.dex ?? "")).toEqual(["", "xyz"]); // no listing
    expect(second.filter((c) => c.type === "metaAndAssetCtxs")).toHaveLength(0); // market data cached 60 s
    const n2 = calls.length;
    await l.retry(A);
    expect(calls.slice(n2).filter((c) => c.type === "clearinghouseState")).toHaveLength(3); // forced listing
    failing = true;
    t += 120_000;
    await l.refresh();
    expect(l.get(A).error).toMatch(/500/);
    expect(l.get(A).data?.positions).toHaveLength(2); // last good data kept (rows turn Unknown after 60 s)
  });
  it("a wallet never listed whose dex list cannot be read is an error, never empty", async () => {
    const { io } = fakeIo({ fail: (b) => b.type === "perpDexs" });
    const l = new HyperliquidLoader({ io, now: () => 1 });
    l.setWallets([B]);
    await l.settle();
    expect(l.get(B).data).toBeUndefined();
    expect(l.get(B).error).toMatch(/HIP-3 dex list/);
  });
});

describe("weight limiter and HTTP", () => {
  it("waits for the window when the next request would exceed the budget", async () => {
    let t = 0;
    const slept: number[] = [];
    const lim = new WeightLimiter(10, () => t, async (ms) => void (slept.push(ms), (t += ms)));
    await lim.take(6);
    await lim.take(4);
    expect(slept).toEqual([]);
    await lim.take(2);
    expect(slept.length).toBe(1);
    expect(t).toBeGreaterThanOrEqual(60_000);
  });
  it("posts JSON to the Info endpoint, counts weight, maps 429 to a rate-limit error", async () => {
    const seen: { url: string; body: string }[] = [];
    const ok = httpHlIo({ fetch: (async (url: string, init: RequestInit) => (seen.push({ url, body: String(init.body) }), new Response("[]"))) as unknown as typeof fetch });
    await ok.info({ type: "clearinghouseState", user: A });
    expect(seen[0]).toEqual({ url: "https://api.hyperliquid.xyz/info", body: JSON.stringify({ type: "clearinghouseState", user: A }) });
    expect(ok.count).toEqual({ requests: 1, weight: 2 });
    const limited = httpHlIo({ fetch: (async () => new Response("", { status: 429 })) as unknown as typeof fetch });
    await expect(limited.info({ type: "perpDexs" })).rejects.toBeInstanceOf(HlRateLimited);
  });
});

describe("alerts: server reads", () => {
  const wallet = (positions: HlWallet["positions"]): HlWallet => ({ address: A, positions, spot: null, dexes: [] });
  const p = (coin: string, szi: string, liq: string | null) => ({ ...parseClearinghouse(ch([pos(coin, szi, { liquidationPx: liq })]), coin.includes(":") ? coin.split(":")[0] : "").positions[0], asset: null });
  const solanaReads = () => ({
    jupiter: async () => {
      throw new Error("Solana venue read for an EVM wallet");
    },
    marks: async () => ({}),
    phoenix: async () => {
      throw new Error("Solana venue read for an EVM wallet");
    },
  });
  it("an EVM wallet reads Hyperliquid only, with hl: ids", async () => {
    const deps = { ...solanaReads(), hyperliquid: async () => wallet([p("BTC", "1", "105"), p("xyz:NVDA", "-2", null)]) } as unknown as ReadDeps;
    const r = await readWatched(A, deps);
    expect(r.errors).toEqual([]);
    expect(r.items.map((i) => [i.id, i.label])).toEqual([
      ["hl:BTC", "Hyperliquid BTC long"],
      ["hl:xyz:NVDA", "Hyperliquid xyz:NVDA short"],
    ]);
    expect(r.items[0].distance).toBeCloseTo((110 - 105) / 110, 12);
    expect(await statusText(A, { ...deps, hyperliquid: async () => wallet([]) } as unknown as ReadDeps)).toMatch(/no open Hyperliquid positions/);
  });
  it("a failed Hyperliquid read is 'could not read', never 'no positions'", async () => {
    const deps = { ...solanaReads(), hyperliquid: async () => Promise.reject(new Error("HTTP 500")) } as unknown as ReadDeps;
    const r = await readWatched(A, deps);
    expect(r.items).toEqual([]);
    expect(r.errors).toEqual(["Hyperliquid: HTTP 500"]);
    expect(await statusText(A, deps)).toMatch(/could not read Hyperliquid/);
  });
  it("the worker keeps each account's HIP-3 listing in the store and lists again after 30 min", async () => {
    const m = new Map<string, string>();
    const store: Store = { get: async (k) => m.get(k) ?? null, set: async (k, v) => (m.set(k, v), true), del: async (k) => void m.delete(k), sadd: async () => {}, srem: async () => {}, smembers: async () => [] };
    const { io, calls } = fakeIo({ ch: { "": ch([pos("BTC", "1")]), xyz: ch([pos("xyz:NVDA", "1")]) } });
    let t = 1_000_000;
    const b = hyperliquidBatch(store, io, () => t);
    await b.prefetch([A, SOL], t + 30_000);
    expect((await b.hyperliquid(A)).positions.map((x) => x.coin)).toEqual(["BTC", "xyz:NVDA"]);
    expect(JSON.parse(m.get(`hl:dex:${A}`)!)).toEqual({ at: t, dexes: ["xyz"] });
    const n = calls.length;
    t += 5 * 60_000;
    await b.prefetch([A], t + 30_000);
    await b.hyperliquid(A);
    expect(calls.slice(n).map((c) => (c.type === "clearinghouseState" ? c.dex ?? "" : c.type))).toEqual(["", "xyz"]); // no perpDexs, no listing, no spot read
    expect(b.stats).toMatchObject({ discovered: 0, reused: 1 });
    t += 30 * 60_000;
    await b.prefetch([A], t + 30_000);
    await b.hyperliquid(A);
    expect(b.stats.discovered).toBe(1);
  });
  it("the worker: a never-listed account without the dex list is an error for this run", async () => {
    const m = new Map<string, string>();
    const store: Store = { get: async (k) => m.get(k) ?? null, set: async (k, v) => (m.set(k, v), true), del: async () => {}, sadd: async () => {}, srem: async () => {}, smembers: async () => [] };
    const { io } = fakeIo({ fail: (b) => b.type === "perpDexs" });
    const b = hyperliquidBatch(store, io, () => 1);
    await b.prefetch([A], 30_000);
    await expect(b.hyperliquid(A)).rejects.toThrow(/HIP-3 dex list/);
  });
});

// Hyperliquid: the Info API parsers and the account read (first dex + HIP-3 listing, fail closed). Synthetic accounts
// and shaped answers only.
import { describe, expect, it } from "vitest";
import { parseClearinghouse, parseMeta, parsePerpDexs, parseSpot, tiersOf, type HlIo } from "../src/hyperliquid/info.ts";
import { readAccount, type HlWallet } from "../src/hyperliquid/wallet.ts";
import { syntheticKey } from "./synthetic.ts";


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

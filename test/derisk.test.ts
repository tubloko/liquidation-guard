// De-risk line (lib/derisk/lines.ts): every option's numbers equal what its action sheet previews for the same amount,
// fed the way the sheet is (the prefilled text through the sheet's own parser, the sheet's own fresh read), per venue:
//   Jupiter Perps   recorded wallet fixtures -> AddCollateralSheet (parseAmount -> previewAdd) and ReduceSheet
//                   (parsePct -> sizeForFraction -> previewReduce)
//   Hyperliquid     shaped Info API answers -> the sheet's readFresh -> afterAdd(Number(text)) / afterReduce(sizeWire)
//   Kamino          recorded main-market reserves -> the row's weighted legs vs readObligation -> lib/kamino/flow predict
//   marginfi        recorded banks and oracles -> the row's weighted legs vs readAccount -> lib/marginfi/flow predict
// Plus the target choice (stored per device, storage failures ignored) and when a line is shown at all.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { fixtureData, fixtureDir, jupiterFixtures } from "./helpers";
import { syntheticKey } from "./synthetic";
import { b58decode } from "@kroklabs/core/tx/base58";
import { buildJupiterWallet } from "@kroklabs/core/jupiter/positions";
import { liquidationPrice, previewReduce } from "@kroklabs/core/risk-core/jupiterMath";
import { distanceToLiq } from "@kroklabs/core/risk-core/jupiterMath";
import * as K from "@kroklabs/core/lending/kamino";
import * as M from "@kroklabs/core/lending/marginfi";
import { newReadCache, readWallets, type LendingIo, type LendingPosition } from "@kroklabs/core/lending/wallet";
import { readObligation } from "@kroklabs/core/kamino/read";
import { readAccount, type Gmo } from "@kroklabs/core/marginfi/read";
import { metrics } from "@kroklabs/core/kamino/math";
import { MARGINFI_PROGRAM_ID } from "@kroklabs/core/marginfi/constants";
import { TOKEN_PROGRAM_ID } from "@kroklabs/core/tx/constants";
import { afterAdd, afterReduce, BASE_TAKER } from "@kroklabs/core/hyperliquid/act/math";
import { sizeWire } from "@kroklabs/core/hyperliquid/act/build";
import { parseClearinghouse, parseMeta, type HlIo } from "../lib/hyperliquid/api";
import { readFresh } from "../lib/hyperliquid/act/exchange";
import { parseAmount, previewAdd, SUPPORTED_COLLATERAL } from "../lib/tx/flow";
import { parsePct, sizeForFraction } from "../lib/tx/reduceFlow";
import { predict as kaminoPredict } from "../lib/kamino/flow";
import { predict as marginfiPredict } from "../lib/marginfi/flow";
import { hyperliquidLine, jupiterLine, lendingLine, loadTarget, saveTarget, targetOf, TARGET_KEY, type DeRiskLine } from "../lib/derisk/lines";
import type { LendingRow } from "../lib/lending/rows";
import { REDUCE_MAX_FRACTION } from "@kroklabs/core/tx/constants";

const risk = (distance: number) => ({ state: "risk" as const, distance });
const opt = (l: DeRiskLine | null, kind: string) => l?.options.find((o) => o.kind === kind);

// ---- Jupiter Perps -----------------------------------------------------------------------------------------------------
describe("Jupiter Perps: the line equals the add-collateral and reduce sheets' previews", () => {
  const cases = jupiterFixtures().flatMap((f) => {
    const w = buildJupiterWallet(f.owner, f.slot, fixtureData(f), f.nowSec);
    return w.positions.flatMap((p) => {
      const custody = w.custodies[p.market], cc = w.custodies[p.collateral];
      if (!p.core || !custody || !cc || !SUPPORTED_COLLATERAL[cc.mint]) return [];
      const liq = Number(liquidationPrice(p.core, custody, cc, { nowSec: BigInt(f.nowSec) }).liquidationPrice) / 1e6;
      const mark = p.side === "long" ? liq / 0.95 : liq / 1.05;
      const collateralPrice = p.collateral === "SOL" ? (p.market === "SOL" ? mark : 150) : 1;
      return [{ p, custody, cc, mark, collateralPrice, nowSec: f.nowSec, dist: distanceToLiq(p.side, mark, liq) }];
    });
  });

  it("covers recorded longs and shorts", () => {
    expect(cases.length).toBeGreaterThanOrEqual(5);
    expect(new Set(cases.map((c) => c.p.side))).toEqual(new Set(["long", "short"]));
  });

  it("add: the prefilled text, parsed as the sheet parses it, previews the line's price and distance", () => {
    for (const c of cases) {
      const l = jupiterLine(risk(c.dist), { p: c.p, custody: c.custody, collateralCustody: c.cc, mark: c.mark, collateralPrice: c.collateralPrice, nowSec: c.nowSec }, 0.1)!;
      const a = opt(l, "add")!;
      expect(a.open?.to === "jupiter" && a.open.action === "add").toBe(true);
      const text = (a.open as { text: string }).text;
      const col = SUPPORTED_COLLATERAL[c.cc.mint];
      const pv = previewAdd({ core: c.p.core!, custody: c.custody, collateralCustody: c.cc }, parseAmount(text, col.decimals)!, col.decimals, c.collateralPrice, c.mark, c.nowSec);
      expect([pv.liqAfter, pv.distAfter, pv.addedUsd]).toEqual([a.liqAfter, a.after, a.usd]);
      expect(pv.distAfter).toBeGreaterThanOrEqual(0.1 - 1e-6);
      expect(a.symbol).toBe(col.symbol);
      expect(l.protect?.href).toBe("https://jup.ag/perps");
    }
  });

  it("reduce: the prefilled share, parsed as the sheet parses it, previews the line's price, distance and fee", () => {
    let seen = 0;
    for (const c of cases) {
      const l = jupiterLine(risk(c.dist), { p: c.p, custody: c.custody, collateralCustody: c.cc, mark: c.mark, collateralPrice: c.collateralPrice, nowSec: c.nowSec }, 0.1);
      const r = opt(l, "reduce");
      if (!r) continue;
      seen++;
      const pct = (r.open as { pct: string }).pct;
      const share = parsePct(pct, REDUCE_MAX_FRACTION * 100)!;
      const pv = previewReduce({ core: c.p.core!, custody: c.custody, collateralCustody: c.cc }, sizeForFraction(c.p.core!.sizeUsd, share), c.mark, c.nowSec);
      expect([pv.liqAfter, pv.distAfter, pv.feeUsd]).toEqual([r.liqAfter, r.after, r.feeUsd]);
      expect(r.share).toBe(share);
    }
    expect(seen).toBeGreaterThan(0);
  });

  it("no line past the target, for an unknown or liquidated row, or for collateral the sheet does not take", () => {
    const c = cases[0];
    const j = { p: c.p, custody: c.custody, collateralCustody: c.cc, mark: c.mark, collateralPrice: c.collateralPrice, nowSec: c.nowSec };
    expect(jupiterLine({ state: "safe", distance: 0.15 }, j, 0.1)).toBeNull();
    expect(jupiterLine({ state: "unknown", distance: 0.05 }, j, 0.1)).toBeNull();
    expect(jupiterLine({ state: "liquidated", distance: 0 }, j, 0.1)).toBeNull();
    expect(jupiterLine(risk(0.05), { ...j, collateralCustody: { ...c.cc, mint: syntheticKey("derisk/other-mint") } }, 0.1)).toBeNull();
  });
});

// ---- Hyperliquid ------------------------------------------------------------------------------------------------------
describe("Hyperliquid: the line equals the sheet's preview over its own fresh read", () => {
  const OWNER = "0x" + "d3".repeat(20);
  const pos = (coin: string, szi: string, mode: "cross" | "isolated", liq: string, value: string) => ({
    type: "oneWay",
    position: {
      coin, szi, leverage: { type: mode, value: 10 }, entryPx: "100.0", positionValue: value, unrealizedPnl: "0", returnOnEquity: "0",
      liquidationPx: liq, marginUsed: "200.0", maxLeverage: 40, cumFunding: { allTime: "0", sinceOpen: "0", sinceChange: "0" },
    },
  });
  const ch = { marginSummary: { accountValue: "5000", totalNtlPos: "0", totalRawUsd: "0", totalMarginUsed: "0" }, crossMarginSummary: { accountValue: "5000", totalNtlPos: "0", totalRawUsd: "0", totalMarginUsed: "0" }, crossMaintenanceMarginUsed: "50", withdrawable: "300", time: 1_796_850_000_000, assetPositions: [pos("BTC", "0.5", "cross", "57000", "30000"), pos("ETH", "-4", "isolated", "2080", "8000")] };
  const META = [
    {
      universe: [{ name: "BTC", szDecimals: 5, maxLeverage: 40, marginTableId: 56 }, { name: "ETH", szDecimals: 4, maxLeverage: 25, marginTableId: 25 }],
      marginTables: [[56, { description: "tiered", marginTiers: [{ lowerBound: "0.0", maxLeverage: 40 }, { lowerBound: "150000000.0", maxLeverage: 20 }] }]],
      collateralToken: 0,
    },
    [{ funding: "0.0000125", oraclePx: "60000", markPx: "60000" }, { funding: "-0.00001", oraclePx: "2000", markPx: "2000" }],
  ];
  const io: HlIo = {
    async info(body) {
      if (body.type === "clearinghouseState") return ch;
      if (body.type === "metaAndAssetCtxs") return META;
      return null;
    },
  } as HlIo;
  const meta = parseMeta(META, "");
  const read = parseClearinghouse(ch, "").positions.map((p) => ({ ...p, asset: meta.assets[p.coin] ?? null }));

  it("the cockpit's market data carries the size decimals the sheet rounds to", () => {
    expect(meta.assets.BTC.szDecimals).toBe(5);
    expect(meta.assets.ETH.szDecimals).toBe(4);
  });

  it("add margin and reduce: same price and distance as the sheet's math on the prefilled value", async () => {
    for (const p of read) {
      const fresh = await readFresh(OWNER, p.coin, undefined, io);
      const dist = (fresh.pos.side === "long" ? fresh.pos.mark - fresh.pos.liq! : fresh.pos.liq! - fresh.pos.mark) / fresh.pos.mark;
      const l = hyperliquidLine(risk(dist), p, 0.1)!;
      const add = opt(l, "add")!;
      // The sheet: text = value.toFixed(2), usd = Number(text), afterAdd(fresh.pos, usd)
      const usd = Number((add.open as { value: number }).value.toFixed(2));
      expect(usd).toBe(add.usd);
      const a = afterAdd(fresh.pos, usd);
      expect([a.liq, a.distance]).toEqual([add.liqAfter, add.after]);
      const red = opt(l, "reduce");
      if (fresh.pos.margin === "isolated") {
        expect(red).toBeUndefined();
        continue;
      }
      // The sheet: closed = sizeWire(min(closeSz, size), szDecimals), afterReduce(fresh.pos, closed, fee); base fee here.
      const closed = Number(sizeWire(Math.min((red!.open as { value: number }).value, fresh.pos.size), fresh.szDecimals));
      const r = afterReduce(fresh.pos, closed, BASE_TAKER);
      expect([r.liq, r.distance]).toEqual([red!.liqAfter, red!.after]);
      expect(red!.after!).toBeGreaterThanOrEqual(0.1 - 1e-9);
      expect(red!.feeUsd).toBeCloseTo(BASE_TAKER * fresh.pos.mark * closed, 9);
    }
  });
});

// ---- lending ----------------------------------------------------------------------------------------------------------
const dir = fixtureDir("lending");
const load = (f: string) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
const bytes = (b64: string) => new Uint8Array(Buffer.from(b64, "base64"));
const put = (b: Uint8Array, o: number, key: string) => b.set(b58decode(key), o);

/** Accounts by key; the row reader is given its discovery directly (no scans). */
function chain(accounts: Map<string, Uint8Array>, nowSec: number): LendingIo {
  return { gpa: async () => [], tokenAccounts: async () => [], gma: async (keys) => keys.map((k) => accounts.get(k) ?? null), nowSec: () => nowSec };
}
const rowOf = (p: LendingPosition, owner: string): LendingRow => ({ ...p, rowId: `${owner}|${p.id}`, owner });

describe("Kamino: the row's weighted legs are the sheet's fresh read; the line equals its predict", () => {
  const fx = load("kamino.json");
  const accounts = new Map<string, Uint8Array>(Object.entries(fx.reserves as Record<string, string>).map(([k, v]) => [k, bytes(v)]));
  accounts.set(K.KAMINO_MAIN_MARKET, bytes(fx.market));
  const newest = Math.max(...[...accounts].filter(([k]) => k !== K.KAMINO_MAIN_MARKET).map(([k, b]) => K.parseReserve(k, b).priceTs));
  const owner = syntheticKey("derisk/kamino-owner");
  const obligations = (fx.cases as { obligation: string }[]).map((c, i) => {
    const b = new Uint8Array(K.OBLIGATION_SIZE);
    put(b, 32, K.KAMINO_MAIN_MARKET);
    put(b, 64, owner);
    b.set(bytes(c.obligation), K.OBLIGATION_SLICE.offset);
    const key = syntheticKey(`derisk/kamino-obligation-${i + 1}`);
    accounts.set(key, b);
    return key;
  });

  it("every recorded obligation: same legs as readObligation, same buffer and SOL price as the row; options preview alike", async () => {
    const io = chain(accounts, newest + 30);
    const w = (await readWallets([{ owner, discovery: { at: 0, kamino: obligations, errors: {} } }], io, newReadCache())).wallets[owner];
    expect(w.positions.length).toBe(obligations.length);
    let options = 0;
    for (const p of w.positions) {
      const f = await readObligation(p.account, io.gma);
      const legs = (s: typeof f.state) => [...s.collateral, ...s.debt].map((l) => [l.reserve, l.decimals, l.weight, l.price, l.sol]);
      expect(legs(p.weighted!)).toEqual(legs(f.state));
      for (const [a, b] of [[p.weighted!.collateral, f.state.collateral], [p.weighted!.debt, f.state.debt]] as const) a.forEach((l, i) => expect(l.amount).toBeCloseTo(b[i].amount, 9));
      const m = metrics(p.weighted!);
      expect(m.buffer!).toBeCloseTo(p.buffer!, 12);
      if (p.liqPrice !== null) expect(m.liqPrice!).toBeCloseTo(p.liqPrice, 6);
      // A target just beyond the row's own metric, so the line shows.
      const row = rowOf(p, owner);
      const now = p.trigger === "sol-down" || p.trigger === "sol-up" ? p.distance! : p.buffer!;
      if (now + 0.05 >= 0.95) continue; // a target must stay below 100 %
      const l = lendingLine({ ...row, state: "risk" }, now + 0.05, true)!;
      expect(l).toBeTruthy();
      expect(l.protect?.href).toBe("https://docs.kamino.com/curators/markets/obligation-orders");
      for (const o of l.options) {
        options++;
        const pf = o.open as { kind: "repay" | "deposit"; reserve: string; text: string };
        const leg = (pf.kind === "repay" ? f.state.debt : f.state.collateral).find((x) => x.reserve === pf.reserve)!;
        const after = kaminoPredict(f, pf.kind, pf.reserve, parseAmount(pf.text, leg.decimals)!);
        if (l.metric === "buffer") expect(after.buffer!).toBeCloseTo(o.after!, 9);
        else expect(after.distance!).toBeCloseTo(o.after!, 9);
        if (o.liqAfter !== null) expect(after.liqPrice!).toBeCloseTo(o.liqAfter, 6);
        expect(o.after!).toBeGreaterThanOrEqual(l.target - 1e-9);
      }
    }
    expect(options).toBeGreaterThan(0);
  });
});

describe("marginfi: the row's weighted legs are the sheet's fresh read; the line equals its predict", () => {
  const fx = load("marginfi.json");
  const banks = fx.banks as Record<string, string>, oracles = fx.oracles as Record<string, string>;
  const pyth = M.parsePythPush(bytes(oracles[M.parseBank(fx.solBank, bytes(banks[fx.solBank])).oracleKeys[0]]))!;
  const owner = syntheticKey("derisk/marginfi-owner");
  const accounts = new Map<string, Uint8Array>([...Object.entries(banks), ...Object.entries(oracles)].map(([k, v]) => [k, bytes(v)]));
  const keys = (fx.cases as { account: string }[]).map((c, i) => {
    const b = new Uint8Array(M.ACCOUNT_SIZE);
    put(b, 8, M.MARGINFI_GROUP);
    put(b, 40, owner);
    b.set(bytes(c.account), M.ACCOUNT_SLICE.offset);
    const key = syntheticKey(`derisk/marginfi-account-${i + 1}`);
    accounts.set(key, b);
    return key;
  });
  const mints = new Set(Object.keys(banks).map((k) => M.parseBank(k, bytes(banks[k])).mint));
  const gmo: Gmo = async (ks) =>
    ks.map((k) => {
      if (banks[k] || keys.includes(k)) return { data: accounts.get(k)!, owner: MARGINFI_PROGRAM_ID };
      if (oracles[k]) return { data: accounts.get(k)!, owner: "oracle" };
      if (mints.has(k)) return { data: new Uint8Array(82), owner: TOKEN_PROGRAM_ID };
      return null;
    });

  it("every recorded account: same legs as readAccount, same buffer as the row; options preview alike", async () => {
    const io = chain(accounts, pyth.publishTime + 30);
    const w = (await readWallets([{ owner, discovery: { at: 0, marginfi: keys, errors: {} } }], io, newReadCache())).wallets[owner];
    expect(w.positions.length).toBeGreaterThan(0);
    let options = 0;
    for (const p of w.positions) {
      if (!p.weighted) continue;
      const f = await readAccount(p.account, gmo);
      const legs = (s: typeof f.state) => [...s.collateral, ...s.debt].map((l) => [l.reserve, l.decimals, l.weight, l.price, l.sol]);
      expect(legs(p.weighted)).toEqual(legs(f.state));
      expect(metrics(p.weighted).buffer!).toBeCloseTo(p.buffer!, 12);
      const row = rowOf(p, owner);
      const now = p.trigger === "sol-down" || p.trigger === "sol-up" ? p.distance! : p.buffer!;
      if (!(now > 0) || p.trigger === "past" || now + 0.05 >= 0.95) continue;
      const l = lendingLine({ ...row, state: "risk" }, now + 0.05, true);
      for (const o of l?.options ?? []) {
        options++;
        const pf = o.open as { kind: "repay" | "deposit"; reserve: string; text: string };
        const leg = (pf.kind === "repay" ? f.state.debt : f.state.collateral).find((x) => x.reserve === pf.reserve)!;
        const after = marginfiPredict(f, pf.kind, pf.reserve, parseAmount(pf.text, leg.decimals)!);
        if (l!.metric === "buffer") expect(after.buffer!).toBeCloseTo(o.after!, 9);
        else expect(after.distance!).toBeCloseTo(o.after!, 9);
        if (o.liqAfter !== null) expect(after.liqPrice!).toBeCloseTo(o.liqAfter, 6);
      }
    }
    expect(options).toBeGreaterThan(0);
  });
});

// ---- target -----------------------------------------------------------------------------------------------------------
describe("target choice", () => {
  it("defaults to each protocol's alert line; 20 % and 30 % are the same for all", () => {
    expect(targetOf("line", "jupiter")).toBe(0.1);
    expect(targetOf("line", "kamino")).toBe(0.12);
    expect(targetOf("0.2", "kamino")).toBe(0.2);
    expect(targetOf("0.3", "hyperliquid")).toBe(0.3);
  });
  it("is stored per device; a blocked or unknown value falls back to the alert line", () => {
    const m = new Map<string, string>();
    const kv = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    expect(loadTarget(kv)).toBe("line");
    saveTarget(kv, "0.3");
    expect(m.get(TARGET_KEY)).toBe("0.3");
    expect(loadTarget(kv)).toBe("0.3");
    m.set(TARGET_KEY, "0.9");
    expect(loadTarget(kv)).toBe("line");
    const blocked = { getItem: () => { throw new Error("SecurityError"); }, setItem: () => { throw new Error("SecurityError"); } };
    expect(loadTarget(blocked)).toBe("line");
    expect(() => saveTarget(blocked, "0.2")).not.toThrow();
    expect(loadTarget(null)).toBe("line");
  });
});

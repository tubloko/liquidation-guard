// Liquidation history and the live feed (docs/liq-history.md): decoders on recorded, scrubbed liquidation transactions
// (test/fixtures/liq-history/transactions.json, scripts/record-liq-fixtures.ts), the Hyperliquid and GMTrade mappings,
// the feed file (merge, parse, no addresses), the public API answer, the /api/rpc history shapes and budget. The card on the board: test/liqHistoryCard.test.ts.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { b58encode } from "@kroklabs/core/tx/base58";
import { b64ToBytes } from "@kroklabs/core/jupiter/bytes";
import type { TxJson } from "../lib/liqHistory/txjson";
import { jupiterLiquidations } from "../lib/liqHistory/jupiter";
import { kaminoLiquidations } from "../lib/liqHistory/kamino";
import { marginfiLiquidations } from "../lib/liqHistory/marginfi";
import { jlendLiquidations, jlendRaw } from "../lib/liqHistory/jlend";
import { gmtradeEvent, gmtradeQuery } from "../lib/liqHistory/gmtrade";
import { hyperliquidLiquidations, type HlFill, type HlLedger } from "../lib/liqHistory/hyperliquid";
import { summarize, type LiqEvent } from "../lib/liqHistory/types";
import { addRun, coverage, emptyFeed, FEED_VENUES, KEEP_PER_VENUE, mergeEvents, parseFeed, toFeedEvent, totals, touches, type FeedEvent } from "../lib/liqHistory/feed";
import { parseRecentQuery, recentLiquidations } from "../lib/publicApi/liquidations";
import { checkHistoryCall } from "@kroklabs/core/rpc/historyCalls";
import { validate } from "@kroklabs/core/rpc/proxy";
import { gate, HISTORY_BURST, TokenBucket } from "../lib/rpc/edgeGuard";
import { syntheticKey } from "./synthetic";

const F = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/liq-history/transactions.json"), "utf8")) as Record<string, TxJson>;
/** Instruction data is stored as "b64:…" in the fixture (a 32-byte base58 string reads like an address to the guard). */
function tx(name: string): TxJson {
  const t = structuredClone(F[name]);
  const fix = <T extends { data: string }>(ix: T): T => ({ ...ix, data: ix.data.startsWith("b64:") ? b58encode(b64ToBytes(ix.data.slice(4))) : ix.data });
  t.transaction.message.instructions = t.transaction.message.instructions.map(fix);
  for (const g of t.meta?.innerInstructions ?? []) g.instructions = g.instructions.map(fix);
  return t;
}
const KNOWN = JSON.parse(fs.readFileSync(path.join(__dirname, "known-accounts.json"), "utf8")) as { synthetic: Record<string, string> };
const close = (a: number | null | undefined, b: number, eps = 1e-6) => expect(Math.abs((a ?? NaN) - b)).toBeLessThan(eps);

describe("decoders on recorded liquidation transactions", () => {
  it("Jupiter Perps: LiquidateFullPositionEvent → size, liquidation fee, move from entry", () => {
    const [e] = jupiterLiquidations(tx("jupiter-1"));
    expect(e).toMatchObject({ venue: "jupiter", market: "SOL", side: "short", kind: "full", source: "event", time: 1796849111 });
    close(e.sizeUsd, 2550.522908);
    close(e.penaltyUsd, 4.601748); // = collateral − loss − close fees, kept by the program (docs/liq-cost.md)
    close(e.price, 61.659894);
    close(e.move, 0.00738067, 1e-7);
    const [e2] = jupiterLiquidations(tx("jupiter-2"));
    close(e2.sizeUsd, 6249.419394);
    close(e2.penaltyUsd, 12.042924);
    // penalty ≈ size / 500 (max leverage), 75–100% of it (docs/liq-cost.md)
    for (const x of [e, e2]) expect(x.penaltyUsd! / (x.sizeUsd! / 500)).toBeGreaterThan(0.75);
  });

  it("Jupiter Perps: a transaction on a position that is not a liquidation decodes to nothing", () => {
    expect(jupiterLiquidations(tx("jupiter-not"))).toEqual([]);
  });

  it("Kamino: obligation, pair, repaid from the refresh log, penalty = repaid × bonus", () => {
    const [a] = kaminoLiquidations(tx("kamino-1"));
    expect(a).toMatchObject({ venue: "kamino", market: "SOL/USDG", kind: "partial", source: "log" });
    close(a.sizeUsd, 129.89365);
    close(a.penaltyUsd, 1.2989365); // 100 bps
    const [b] = kaminoLiquidations(tx("kamino-2"));
    expect(b.market).toBe("SOL/USDC");
    close(b.sizeUsd, 121.82574);
    const [c] = kaminoLiquidations(tx("kamino-eth"));
    expect(c.market).toBe("ETH/USDC");
    close(c.penaltyUsd! / c.sizeUsd!, 0.05); // ETH reserve: 500 bps
    // the liquidated obligation (the instruction's account 1) is one of the fixture's synthetic keys
    const synth = Object.entries(KNOWN.synthetic).filter(([l]) => l.startsWith("liq-history/kamino-1/")).map(([, k]) => k);
    expect(synth).toContain(a.account);
  });

  it("marginfi: receivership event → seized − repaid; classic event → pair only, not valued", () => {
    const [a] = marginfiLiquidations(tx("marginfi-1"));
    expect(a).toMatchObject({ venue: "marginfi", source: "event", kind: "partial" });
    expect(a.market.startsWith("USDC/")).toBe(true);
    close(a.sizeUsd, 1170.680089667252);
    close(a.penaltyUsd, 113.69781663862818); // the keeper research's measured bonus for this event (k149_exact_v2)
    close(a.penaltyUsd! / a.sizeUsd!, 0.0971, 1e-3); // before the FeeState change on 2026-10-12: cap was 10%
    const [b] = marginfiLiquidations(tx("marginfi-2"));
    close(b.penaltyUsd, 409.18432110943013);
    const [c] = marginfiLiquidations(tx("marginfi-classic"));
    expect(c).toMatchObject({ market: "BONK/USDC", sizeUsd: null, penaltyUsd: null });
  });

  it("Jupiter Lend: logLiquidate amounts, vault and mints; USD and penalty from the context", () => {
    const [r] = jlendRaw(tx("jlend-1"));
    expect(r.debtRaw).toBe(1413445777n);
    expect(r.colRaw).toBe(16894250412n);
    const [e] = jlendLiquidations(tx("jlend-1"), { penalty: (k) => (k === r.vaultConfig ? 0.01 : undefined), usd: (m) => (m === r.borrowMint ? 1 : undefined) });
    expect(e.market).toBe("SOL/USDC");
    close(e.sizeUsd, 1413.445777); // USDC 6 decimals, from the transaction's token balances
    close(e.penaltyUsd, 14.13445777);
    const [u] = jlendLiquidations(tx("jlend-2"), { penalty: () => 0.03, usd: () => undefined });
    expect(u).toMatchObject({ market: "JLP/JupUSD", sizeUsd: null, penaltyUsd: null });
  });

  it("each venue decoder ignores the other venues' transactions and failed transactions", () => {
    for (const name of Object.keys(F)) {
      const t = tx(name);
      const n = [jupiterLiquidations(t), kaminoLiquidations(t), marginfiLiquidations(t), jlendRaw(t)].filter((x) => x.length > 0).length;
      expect(n, name).toBe(name === "jupiter-not" ? 0 : 1);
      const failed = { ...t, meta: { ...t.meta!, err: { InstructionError: [0, "Custom"] } } };
      expect([...jupiterLiquidations(failed), ...kaminoLiquidations(failed), ...marginfiLiquidations(failed), ...jlendRaw(failed)]).toEqual([]);
    }
  });

  it("fixtures hold no signature or wallet of the recorded transactions (synthetic signatures)", () => {
    for (const [name, t] of Object.entries(F)) expect(t.transaction.signatures[0].length, name).toBeGreaterThan(80);
    expect(JSON.stringify(F)).not.toMatch(/"(fee|rewards|computeUnitsConsumed|owner)"/);
  });
});

describe("Hyperliquid and GMTrade mappings", () => {
  const user = "0x" + "ab".repeat(20);
  const other = "0x" + "cd".repeat(20);
  const fill = (o: Partial<HlFill>): HlFill => ({ coin: "SOL", px: "100", sz: "1", side: "A", time: 1_800_000_000_000, fee: "0.05", hash: "0x01", startPosition: "3", ...o });

  it("market liquidation: the account's own fills grouped by hash and coin; penalty = their fees", () => {
    const fills = [
      fill({ sz: "2", fee: "0.09", liquidation: { liquidatedUser: user, markPx: "99.9", method: "market" } }),
      fill({ sz: "1", fee: "0.045", liquidation: { liquidatedUser: user, markPx: "99.9", method: "market" } }),
      fill({ hash: "0x02", liquidation: { liquidatedUser: other, markPx: "1", method: "market" } }), // a counterparty's liquidation
      fill({ hash: "0x03" }), // an ordinary fill
    ];
    const ev = hyperliquidLiquidations(user, fills, []);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ venue: "hyperliquid", market: "SOL", side: "long", kind: "full", source: "api", time: 1_800_000_000 });
    close(ev[0].sizeUsd, 300);
    close(ev[0].penaltyUsd, 0.135);
  });

  it("backstop: the account value goes once per takeover (largest ledger entry), a ledger-only takeover still counts", () => {
    const fills = [
      fill({ coin: "STRK", hash: "0xaa", fee: "0", startPosition: "-10", liquidation: { liquidatedUser: user, markPx: "1", method: "backstop" } }),
      fill({ coin: "ARB", hash: "0xaa", fee: "0", startPosition: "5", liquidation: { liquidatedUser: user, markPx: "1", method: "backstop" } }),
    ];
    const ledger: HlLedger[] = [
      { time: 1_800_000_000_000, hash: "0xaa", delta: { type: "liquidation", accountValue: "845.1", leverageType: "Cross", liquidatedPositions: [{ coin: "STRK", szi: "-10" }] } },
      { time: 1_800_000_000_000, hash: "0xaa", delta: { type: "liquidation", accountValue: "414.6", leverageType: "Cross", liquidatedPositions: [{ coin: "ARB", szi: "5" }] } },
      { time: 1_799_000_000_000, hash: "0xbb", delta: { type: "liquidation", accountValue: "12", leverageType: "Isolated", liquidatedPositions: [{ coin: "BTC", szi: "-0.1" }] } },
    ];
    const ev = hyperliquidLiquidations(user, fills, ledger);
    expect(ev.map((e) => [e.market, e.kind, e.side, e.penaltyUsd])).toEqual([
      ["STRK", "backstop", "short", 845.1],
      ["ARB", "backstop", "long", 0],
      ["BTC", "backstop", "short", 12],
    ]);
    expect(summarize(ev).penaltyUsd).toBeCloseTo(857.1, 6);
  });

  it("GMTrade: indexer row → size, liquidation fee x collateral price, move from entry; query shape", () => {
    // Values of a real liquidation row (2026-12-10): size $17,807.99, fee 8,905,582 USDC units at $0.999822.
    const row = {
      id: "x",
      ts: "2026-12-10T09:21:24.000Z",
      flags: "1",
      marketToken: "mkt",
      user: syntheticKey("liq-history/gmtrade-user"),
      executionPrice: "5780853775776",
      beforeSizeInUsd: "1780799270937453033160704",
      beforeSizeInTokens: "306642020468",
      feesLiquidationFeeAmount: "8905582",
      pricesLongMin: "5962735000000",
      pricesShortMin: "99982200000000",
    };
    const e = gmtradeEvent(row, () => "SOL/USD[WSOL-USDC]")!;
    expect(e).toMatchObject({ venue: "gmtrade", market: "SOL", side: "long", kind: "full", source: "indexer", time: Date.parse(row.ts) / 1000 });
    close(e.sizeUsd, 17807.99270937453, 1e-6);
    close(e.penaltyUsd! / e.sizeUsd!, 0.0005, 1e-6); // 5 bps market factor (docs/liq-cost.md)
    close(e.move, -0.00459, 1e-4);
    expect(gmtradeEvent(row, () => "USD/MXN[USDC-USDC]")!.market).toBe("USD/MXN");
    const q = JSON.parse(gmtradeQuery({ limit: 900, user: "U", sinceIso: "2026-12-01T00:00:00.000Z" })).query as string;
    expect(q).toContain("limit: 500");
    expect(q).toContain('user_eq: "U"');
    expect(q).toContain('feesLiquidationFeeAmount_gt: "0"');
    expect(q).toContain("orderBy: timestamp_DESC");
  });
});

// ---- feed ----------------------------------------------------------------------------------------------------------

const ev = (o: Partial<FeedEvent> & { id: string; time: number }): FeedEvent => ({ venue: "jupiter", market: "SOL", side: "long", sizeUsd: 1000, penaltyUsd: 2, kind: "full", source: "event", ...o });
const NOW = 1_800_000_000;

describe("live feed file", () => {
  it("toFeedEvent drops the account and the transaction and rounds", () => {
    const e: LiqEvent = { venue: "kamino", time: NOW, market: "SOL/USDC", sizeUsd: 123.456, penaltyUsd: 1.23456, kind: "partial", source: "log", how: "x", account: syntheticKey("liq-history/feed-a"), tx: "sig" };
    const f = toFeedEvent(e, "0123456789abcdef");
    expect(f).toEqual({ id: "0123456789abcdef", venue: "kamino", time: NOW, market: "SOL/USDC", sizeUsd: 123.46, penaltyUsd: 1.23, kind: "partial", source: "log" });
  });

  it("merge: deduplicated by id, newest first, capped per venue and by age", () => {
    const old = Array.from({ length: KEEP_PER_VENUE + 5 }, (_, i) => ev({ id: i.toString(16).padStart(16, "0"), time: NOW - 100 - i }));
    const add = [ev({ id: "f".repeat(16), time: NOW }), ev({ id: "0".repeat(16), time: NOW - 100 }), ev({ id: "e".repeat(16), time: NOW - 8 * 86400, venue: "kamino" })];
    const m = mergeEvents(old, add, NOW);
    expect(m[0].id).toBe("f".repeat(16));
    expect(m.filter((e) => e.venue === "jupiter")).toHaveLength(KEEP_PER_VENUE);
    expect(m.some((e) => e.venue === "kamino")).toBe(false); // older than 7 days
    expect(new Set(m.map((e) => e.id)).size).toBe(m.length);
  });

  it("parse: drops bad events and venues; coverage and totals", () => {
    const f = { ...emptyFeed(), generatedAt: new Date(NOW * 1000).toISOString(), events: [ev({ id: "a".repeat(16), time: NOW - 60 }), { id: "nope", venue: "x" }], venues: { jupiter: addRun(undefined, { at: NOW, from: NOW - 600, to: NOW, listed: 10, checked: 8 }, NOW), bogus: {} } };
    const p = parseFeed(JSON.parse(JSON.stringify(f)))!;
    expect(p.events).toHaveLength(1);
    expect(Object.keys(p.venues)).toEqual(["jupiter"]);
    expect(coverage(p.venues.jupiter, NOW - 86400)).toBeCloseTo(0.8, 9);
    expect(coverage(undefined, 0)).toBeNull();
    expect(totals(p.events, NOW - 86400)).toMatchObject({ count: 1, sizeUsd: 1000, penaltyUsd: 2 });
    expect(parseFeed({ version: 2 })).toBeNull();
  });

  it("touches: perps by market, lending by either leg (SOL also matches LSTs)", () => {
    expect(touches(ev({ id: "1".repeat(16), time: 0 }), "SOL")).toBe(true);
    expect(touches(ev({ id: "1".repeat(16), time: 0, market: "BTC" }), "SOL")).toBe(false);
    expect(touches(ev({ id: "1".repeat(16), time: 0, side: undefined, market: "JitoSOL/USDC" }), "SOL")).toBe(true);
    expect(touches(ev({ id: "1".repeat(16), time: 0, side: undefined, market: "USDC/WBTC" }), "BTC")).toBe(true);
  });

  it("public API answer: who-agnostic, filters, totals, coverage; no address-like string", () => {
    const feed = {
      ...emptyFeed(),
      generatedAt: new Date(NOW * 1000).toISOString(),
      events: [ev({ id: "a".repeat(16), time: NOW - 60 }), ev({ id: "b".repeat(16), time: NOW - 120, venue: "kamino", market: "SOL/USDC", side: undefined, kind: "partial", source: "log" })],
      venues: { jupiter: addRun(undefined, { at: NOW, from: NOW - 600, to: NOW, listed: 4, checked: 4 }, NOW) },
    };
    const q = parseRecentQuery(new URL("https://x/api/v0/liquidations/recent?limit=5&market=sol"));
    expect(typeof q).toBe("object");
    const a = recentLiquidations(feed, q as Exclude<typeof q, string>, NOW * 1000);
    expect(a.liquidations).toHaveLength(2);
    expect(a.last24h.count).toBe(2);
    expect(a.coverage.jupiter.last24h).toBe(1);
    expect(a.coverage.kamino.last24h).toBeNull();
    expect(a.freshness).toBe("fresh");
    expect(JSON.stringify(a)).not.toMatch(/[1-9A-HJ-NP-Za-km-z]{32,}/);
    expect(Object.keys(a.liquidations[0]).sort()).toEqual(["kind", "market", "moveFromEntry", "penaltyUsd", "side", "sizeUsd", "source", "time", "venue", "venueName"]);
    expect(parseRecentQuery(new URL("https://x/?limit=0"))).toMatch(/limit/);
    expect(parseRecentQuery(new URL("https://x/?venue=hyperliquid"))).toMatch(/unknown venue/);
    expect(FEED_VENUES).not.toContain("hyperliquid");
  });
});

// ---- RPC allow-list and budget ------------------------------------------------------------------------------------

const SIG = b58encode(new Uint8Array(64).fill(7));
const ADDR = syntheticKey("liq-history/rpc-addr");
const body = (method: string, params: unknown[]) => JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });

describe("/api/rpc history shapes", () => {
  it("allows exactly the loader's getSignaturesForAddress and getTransaction", () => {
    expect(checkHistoryCall("getSignaturesForAddress", [ADDR, { limit: 1000, commitment: "confirmed" }])).toBeNull();
    expect(checkHistoryCall("getSignaturesForAddress", [ADDR, { limit: 3, before: SIG }])).toBeNull();
    expect(checkHistoryCall("getTransaction", [SIG, { encoding: "json", maxSupportedTransactionVersion: 1, commitment: "confirmed" }])).toBeNull();
    expect((validate(body("getTransaction", [SIG, { encoding: "json", maxSupportedTransactionVersion: 0 }])) as { ok: boolean }).ok).toBe(true);
  });
  it("refuses other shapes", () => {
    expect(checkHistoryCall("getSignaturesForAddress", [ADDR, { limit: 1001 }])).toMatch(/limit/);
    expect(checkHistoryCall("getSignaturesForAddress", [ADDR, {}])).toMatch(/limit/);
    expect(checkHistoryCall("getSignaturesForAddress", [ADDR, { limit: 5, until: SIG }])).toMatch(/not allowed/);
    expect(checkHistoryCall("getSignaturesForAddress", ["not-an-address", { limit: 5 }])).toMatch(/address/);
    expect(checkHistoryCall("getTransaction", [SIG, { encoding: "jsonParsed", maxSupportedTransactionVersion: 1 }])).toMatch(/json/);
    expect(checkHistoryCall("getTransaction", [SIG, { encoding: "json" }])).toMatch(/maxSupported/);
    expect(checkHistoryCall("getTransaction", [ADDR, { encoding: "json", maxSupportedTransactionVersion: 0 }])).toMatch(/signature/);
    expect(checkHistoryCall("getTransaction", [SIG, { encoding: "json", maxSupportedTransactionVersion: 0, commitment: "processed" }])).toMatch(/commitment/);
    expect((validate(body("getTransaction", [SIG, { encoding: "base64", maxSupportedTransactionVersion: 0 }])) as { res: { status: number } }).res.status).toBe(403);
    expect((validate(body("getBlock", [1])) as { res: { status: number } }).res.status).toBe(403);
  });
  it("history calls take a token from their own per-IP budget", async () => {
    const req = () => new Request("https://x/api/rpc", { method: "POST", headers: { origin: "http://localhost:3000", "x-forwarded-for": "9.9.9.9" }, body: body("getTransaction", [SIG, { encoding: "json", maxSupportedTransactionVersion: 1 }]) });
    const general = new TokenBucket(10_000, 100);
    const history = new TokenBucket(HISTORY_BURST, 0.5);
    let ok = 0;
    let refused = 0;
    for (let i = 0; i < HISTORY_BURST + 5; i++) {
      const g = await gate(req(), {}, general, 0, new TokenBucket(), history);
      if (g.ok) ok++;
      else (refused++, expect(g.message).toBe("history rate limit"));
    }
    expect([ok, refused]).toEqual([HISTORY_BURST, 5]);
  });
});

describe("per-wallet reader", () => {
  it("waits and retries a rate-limited discovery, gives up on other errors", async () => {
    const { afterLimit } = await import("../lib/liqHistory/wallet");
    const waits: number[] = [];
    let n = 0;
    const r = await afterLimit(async () => (++n < 3 ? Promise.reject(Object.assign(new Error("HTTP 429"), { status: 429 })) : "ok"), [1, 2, 3], async (ms) => void waits.push(ms));
    expect([r, n, waits]).toEqual(["ok", 3, [1, 2]]);
    await expect(afterLimit(async () => Promise.reject(new Error("boom")), [1], async () => {})).rejects.toThrow("boom");
  });
});

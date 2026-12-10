// Hyperliquid actions (lib/hyperliquid/act/*): wire formatting, preview math, the guard's tamper cases, the exchange
// answer parser, the one-time key approval check and the EVM wallet's error mapping. Keys are generated per test.
import { describe, expect, it } from "vitest";
import { addIsolatedMargin, assetId, decimalString, nextNonce, priceWire, reduceOrder, sizeWire, toPerpTransfer, usdToNtli } from "../lib/hyperliquid/act/build";
import { addForDistance, afterAdd, afterReduce, boundPrice, distanceOf, liqFor, marginAvailable, reduceForDistance, type HlPos } from "../lib/hyperliquid/act/math";
import { checkAction, HlRejected, prepare, SignatureMismatch, verifySigned, type Intent } from "../lib/hyperliquid/act/guard";
import { addressOfKey, randomKey, signTyped, type TypedData } from "../lib/hyperliquid/act/sign";
import { assetOf, dexIndexOf, hlPos, modeOf, parseExchange, type SendOutcome } from "../lib/hyperliquid/act/exchange";
import { approveAgent, checkApprove, OneTimeKey, ONE_TIME_KEY_ENABLED, signL1 } from "../lib/hyperliquid/act/agent";
import { primaryAction, perpsItem } from "../lib/layout/phone";
import type { CockpitRow } from "../lib/multi/merge";
import { isChainMismatch, walletError } from "../lib/wallet/evm";
import { alertLink, parseAlertParams } from "../lib/alerts/deeplink";
import { parseMine, recordConnection } from "../lib/watchlist/access";
import { ACTION_NAMES } from "../lib/metrics/shared";

const sigHex = (s: { r: string; s: string; v: number }) => `${s.r}${s.s.slice(2)}${s.v.toString(16)}`;
const wallet = () => {
  const key = randomKey();
  return { key, address: addressOfKey(key) };
};

describe("wire formatting", () => {
  it("prices: 5 significant figures, at most 6 − szDecimals decimals, no trailing zeros", () => {
    expect(priceWire(50152.8, 5)).toBe("50153");
    expect(priceWire(1670.1, 4)).toBe("1670.1");
    expect(priceWire(1.234567, 2)).toBe("1.2346");
    expect(priceWire(0.0045123, 0)).toBe("0.004512");
    expect(priceWire(62.929, 2)).toBe("62.929");
    expect(() => priceWire(0, 2)).toThrow();
  });
  it("sizes round down to the lot; USD to 6-decimal ints", () => {
    expect(sizeWire(0.123456, 3)).toBe("0.123");
    expect(sizeWire(0.0147, 4)).toBe("0.0147");
    expect(sizeWire(2, 0)).toBe("2");
    expect(usdToNtli(1)).toBe(1_000_000);
    expect(usdToNtli(12.3456789)).toBe(12_345_678);
    expect(decimalString(1.5, 6)).toBe("1.5");
  });
  it("asset ids: main dex = universe index; HIP-3 = 100000 + 10000 x dex index + index", () => {
    expect(assetId(4, 0)).toBe(4);
    expect(assetId(1, 1)).toBe(110_001);
    expect(assetId(3, 2)).toBe(120_003);
  });
  it("nonces strictly increase", () => {
    const a = nextNonce(1000), b = nextNonce(1000);
    expect(b).toBeGreaterThan(a);
  });
  it("builds actions in the SDK's field order", () => {
    expect(Object.keys(reduceOrder({ asset: 1, positionSide: "long", price: "1", size: "1" }).orders[0])).toEqual(["a", "b", "p", "s", "r", "t"]);
    expect(reduceOrder({ asset: 1, positionSide: "long", price: "1", size: "1" }).orders[0].b).toBe(false);
    expect(reduceOrder({ asset: 1, positionSide: "short", price: "1", size: "1" }).orders[0].b).toBe(true);
    expect(Object.keys(addIsolatedMargin(3, 5))).toEqual(["type", "asset", "isBuy", "ntli"]);
    expect(Object.keys(toPerpTransfer(5, "0xa4b1", true, 9))).toEqual(["type", "signatureChainId", "hyperliquidChain", "amount", "toPerp", "nonce"]);
  });
});

describe("preview math (docs/hyperliquid.md formula)", () => {
  // A cross long like W1 ETH in docs/hyperliquid.md: mark 1505.50, liq 1103.916, 25x max → l = 0.02.
  const long: HlPos = { side: "long", size: 10, mark: 1505.5, liq: 1103.916, l: 0.02, margin: "cross" };
  const short: HlPos = { side: "short", size: 2, mark: 50152.8, liq: 57182.78, l: 1 / 80, margin: "isolated" };
  it("margin_available round-trips Hyperliquid's own liquidation price", () => {
    for (const p of [long, short]) expect(liqFor(p, marginAvailable(p)!, p.size)).toBeCloseTo(p.liq!, 6);
  });
  it("adding margin moves the price away; target distance is met exactly", () => {
    const a = afterAdd(long, 1000);
    expect(a.liq!).toBeLessThan(long.liq!);
    const need = addForDistance(long, 0.4)!;
    expect(afterAdd(long, need).distance!).toBeCloseTo(0.4, 9);
    expect(addForDistance(long, 0.1)).toBe(0);
    const s = afterAdd(short, 500);
    expect(s.liq!).toBeGreaterThan(short.liq!);
  });
  it("reducing a cross position frees maintenance margin; the target-distance size is exact", () => {
    const r = afterReduce(long, 5, 0.00045);
    expect(r.size).toBe(5);
    expect(r.distance!).toBeGreaterThan(distanceOf("long", long.mark, long.liq)!);
    const closed = reduceForDistance(long, 0.5, 0.00045)!;
    expect(afterReduce(long, closed, 0.00045).distance!).toBeCloseTo(0.5, 9);
    expect(reduceForDistance(long, 0.1, 0.00045)).toBe(0);
    expect(afterReduce(long, 10, 0.00045)).toEqual({ liq: null, distance: null, size: 0 });
  });
  it("reducing an isolated position barely moves its price; no target size for isolated", () => {
    const r = afterReduce(short, 1, 0.00045);
    expect(Math.abs(r.liq! - short.liq!) / short.liq!).toBeLessThan(0.002);
    expect(reduceForDistance(short, 0.3, 0.00045)).toBeNull();
  });
  it("no liquidation price → nothing to compute", () => {
    expect(afterAdd({ ...long, liq: null }, 100).liq).toBeNull();
    expect(addForDistance({ ...long, liq: null }, 0.2)).toBeNull();
  });
  it("price bound is against the position", () => {
    expect(boundPrice("long", 100, 0.01)).toBe(99);
    expect(boundPrice("short", 100, 0.01)).toBe(101);
  });
  it("hlPos takes the mark from positionValue and l from the tier at the liquidation price", () => {
    const p = hlPos({ coin: "ETH", dex: "", szi: -2, entryPx: 1, positionValue: 3000, unrealizedPnl: 0, liquidationPx: 2000, marginUsed: 100, marginMode: "cross", leverage: 10, maxLeverage: 25, fundingSinceOpen: null }, [{ lowerBound: 0, maxLeverage: 25 }]);
    expect(p).toEqual({ side: "short", size: 2, mark: 1500, liq: 2000, l: 0.02, margin: "cross" });
  });
});

describe("guard", () => {
  const w = wallet();
  const reduce: Intent = { kind: "reduce", owner: w.address, asset: 4, positionSide: "long", positionSize: 2, mark: 1500, szDecimals: 4, size: 1, bound: 0.01 };
  const good = reduceOrder({ asset: 4, positionSide: "long", price: priceWire(boundPrice("long", 1500, 0.01), 4), size: "1" });
  const iso: Intent = { kind: "addIsolated", owner: w.address, asset: 4, margin: "isolated", usd: 25 };
  const tr: Intent = { kind: "toPerp", owner: w.address, usd: 10, chainIdHex: "0xa4b1", mainnet: true };
  const reject = (i: Intent, a: unknown, nonce = 1) => expect(() => checkAction(i, a as never, nonce)).toThrow(HlRejected);

  it("passes the actions it builds", () => {
    expect(() => checkAction(reduce, good, 1)).not.toThrow();
    expect(() => checkAction(iso, addIsolatedMargin(4, 25), 1)).not.toThrow();
    expect(() => checkAction(tr, toPerpTransfer(10, "0xa4b1", true, 7), 7)).not.toThrow();
  });
  it("refuses tampered orders", () => {
    const o = good.orders[0];
    const with_ = (p: object) => ({ ...good, orders: [{ ...o, ...p }] });
    reject(reduce, with_({ r: false })); // not reduce-only
    reject(reduce, with_({ b: true })); // opens/adds on the other side
    reject(reduce, with_({ a: 5 })); // another market
    reject(reduce, with_({ s: "3" })); // more than the position
    reject(reduce, with_({ s: "0.5" })); // not what was chosen
    reject(reduce, with_({ p: "1400" })); // beyond the bound
    reject(reduce, with_({ p: "1600" })); // above the mark for a sell
    reject(reduce, with_({ t: { limit: { tif: "Gtc" } } })); // could rest on the book
    reject(reduce, with_({ c: "0x00000000000000000000000000000001" })); // extra field
    reject(reduce, { ...good, builder: { b: "0x" + "01".repeat(20), f: 10 } }); // builder fee
    reject(reduce, { ...good, grouping: "normalTpsl" });
    reject(reduce, { ...good, orders: [o, o] });
    reject(reduce, addIsolatedMargin(4, 25));
  });
  it("refuses tampered margin and transfer actions", () => {
    reject(iso, { ...addIsolatedMargin(4, 25), ntli: -25_000_000 }); // removing margin
    reject(iso, addIsolatedMargin(4, 26));
    reject(iso, addIsolatedMargin(5, 25));
    reject({ ...iso, margin: "cross" } as Intent, addIsolatedMargin(4, 25));
    reject(tr, { ...toPerpTransfer(10, "0xa4b1", true, 7), toPerp: false }, 7); // perps → spot
    reject(tr, toPerpTransfer(10, "0x1", true, 7), 7); // not the wallet's chain
    reject(tr, toPerpTransfer(10, "0xa4b1", false, 7), 7); // testnet
    reject(tr, toPerpTransfer(11, "0xa4b1", true, 7), 7);
    reject(tr, toPerpTransfer(10, "0xa4b1", true, 7), 8); // nonce differs from the request's
    reject({ ...tr, owner: w.address.toUpperCase() } as Intent, toPerpTransfer(10, "0xa4b1", true, 7), 7);
  });
  it("verifySigned: the owner's signature over the shown data passes and yields the exact body", () => {
    const p = prepare(reduce, good, { nonce: 1765360000000, expiresAfter: 1765360090000, mainnet: true });
    const v = verifySigned(p, sigHex(signTyped(p.typed, w.key)), w.address);
    expect(JSON.parse(v.body)).toEqual({ action: JSON.parse(p.actionJson), nonce: 1765360000000, signature: v.signature, vaultAddress: null, expiresAfter: 1765360090000 });
    expect(Object.isFrozen(p.action)).toBe(true);
    const t = prepare(tr, toPerpTransfer(10, "0xa4b1", true, 1765360000001), { nonce: 1765360000001, expiresAfter: null, mainnet: true });
    const tb = JSON.parse(verifySigned(t, sigHex(signTyped(t.typed, w.key)), w.address).body);
    expect(Object.keys(tb)).toEqual(["action", "nonce", "signature"]);
  });
  it("verifySigned: another account, another payload, another network or a broken signature are refused", () => {
    const p = prepare(reduce, good, { nonce: 1765360000000, expiresAfter: null, mainnet: true });
    const other = wallet();
    expect(() => verifySigned(p, sigHex(signTyped(p.typed, other.key)), w.address)).toThrow(SignatureMismatch);
    const swapped: TypedData = { ...p.typed, message: { ...p.typed.message, source: "b" } };
    expect(() => verifySigned(p, sigHex(signTyped(swapped, w.key)), w.address)).toThrow(SignatureMismatch);
    const p2 = prepare({ ...reduce, size: 0.5 } as Intent, reduceOrder({ asset: 4, positionSide: "long", price: good.orders[0].p, size: "0.5" }), { nonce: 2, expiresAfter: null, mainnet: true });
    expect(() => verifySigned(p, sigHex(signTyped(p2.typed, w.key)), w.address)).toThrow();
    expect(() => verifySigned(p, "0xdeadbeef", w.address)).toThrow();
    expect(() => verifySigned(p, sigHex(signTyped(p.typed, w.key)), other.address)).toThrow(HlRejected);
    expect(() => ((p.action as { type: string }).type = "x")).toThrow();
  });
  it("transfers never carry an expiry", () => {
    expect(() => prepare(tr, toPerpTransfer(10, "0xa4b1", true, 7), { nonce: 7, expiresAfter: 9, mainnet: true })).toThrow(HlRejected);
  });
});

describe("exchange answers and reads", () => {
  it("parses fills, IOC misses, refusals and unknowns", () => {
    expect(parseExchange(200, { status: "ok", response: { type: "order", data: { statuses: [{ filled: { totalSz: "0.02", avgPx: "1891.4", oid: 1 } }] } } })).toEqual({ k: "filled", size: 0.02, avgPx: 1891.4 });
    expect(parseExchange(200, { status: "ok", response: { type: "order", data: { statuses: [{ error: "Order could not immediately match against any resting orders. asset=1" }] } } }).k).toBe("not-filled");
    expect(parseExchange(200, { status: "ok", response: { type: "order", data: { statuses: [{ error: "Order must have minimum value of $10." }] } } })).toEqual({ k: "refused", reason: "Order must have minimum value of $10." });
    expect(parseExchange(200, { status: "ok", response: { type: "default" } })).toEqual({ k: "accepted" });
    expect(parseExchange(200, { status: "err", response: "User or API Wallet 0x00 does not exist." }).k).toBe("refused");
    expect(parseExchange(502, null).k).toBe("unknown");
    expect(parseExchange(200, { status: "ok", response: { type: "order", data: { statuses: [{ resting: { oid: 3 } }] } } }).k).toBe("unknown");
  });
  it("finds the asset index, szDecimals and HIP-3 dex index", () => {
    const meta = [{ universe: [{ name: "BTC", szDecimals: 5 }, { name: "ETH", szDecimals: 4 }] }, []];
    expect(assetOf(meta, "ETH")).toEqual({ index: 1, szDecimals: 4 });
    expect(() => assetOf(meta, "SOL")).toThrow();
    expect(dexIndexOf([null, { name: "xyz" }, { name: "abc" }], "abc")).toBe(2);
    expect(dexIndexOf(null, "")).toBe(0);
    expect(() => dexIndexOf([null, { name: "xyz" }], "nope")).toThrow();
    expect(modeOf("unifiedAccount")).toBe("unified");
    expect(modeOf("disabled")).toBe("standard");
    expect(modeOf("portfolioMargin")).toBe("portfolio");
  });
});

describe("one-time key (on, owner 2026-12-10) and wallet errors", () => {
  it("is on (owner decision 2026-12-10)", () => {
    expect(ONE_TIME_KEY_ENABLED).toBe(true);
  });
  it("approval names our key and a short expiry", () => {
    const k = wallet();
    const a = approveAgent(k.address, "0xa4b1", true, 1765360000000);
    expect(() => checkApprove(a, k.address, "0xa4b1", true)).not.toThrow();
    expect(() => checkApprove({ ...a, agentAddress: wallet().address }, k.address, "0xa4b1", true)).toThrow();
    expect(() => checkApprove({ ...a, agentName: "krok valid_until 1781000000000" }, k.address, "0xa4b1", true)).toThrow();
    expect(() => checkApprove({ ...a, agentName: "" }, k.address, "0xa4b1", true)).toThrow();
  });

  // A MetaMask-like wallet: refuses the chain-1337 domain, signs anything else with the owner's key.
  const MISMATCH = 'Provided chainId "1337" must match the active chainId "42161"';
  const setup = (opts: { direct?: boolean; signer?: Uint8Array; approval?: SendOutcome; chain?: string } = {}) => {
    const w = wallet();
    const intent: Intent = { kind: "addIsolated", owner: w.address, asset: 4, margin: "isolated", usd: 5 };
    const now = Date.now();
    const p = prepare(intent, addIsolatedMargin(4, 5), { nonce: now, expiresAfter: now + 90_000, mainnet: true });
    const k = new OneTimeKey("0xa4b1", true, now + 1);
    const asked: string[] = [];
    const sent: string[] = [];
    const deps = {
      walletSign: async (json: string) => {
        asked.push(json);
        const t = JSON.parse(json) as TypedData;
        if (t.domain.chainId === 1337 && !opts.direct) throw Object.assign(new Error(MISMATCH), { code: -32603 });
        return sigHex(signTyped(t, opts.signer ?? w.key));
      },
      chainId: async () => opts.chain ?? "0xa4b1",
      send: async (b: string): Promise<SendOutcome> => (sent.push(b), opts.approval ?? { k: "accepted" }),
      isChainMismatch: (e: unknown) => isChainMismatch(walletError(e)),
    };
    return { w, p, k, asked, sent, deps };
  };

  it("prefers direct signing: a wallet that signs chain 1337 never approves a key, and the key is wiped unused", async () => {
    const { w, p, k, asked, sent, deps } = setup({ direct: true });
    const r = await signL1(p, w.address, w.address, k, deps);
    expect(r.via).toBe("wallet");
    expect(asked).toEqual([p.typedJson]);
    expect(sent).toEqual([]);
    expect(k.used).toBe(false);
    expect(k.wiped).toBe(true);
    expect(JSON.parse(r.body).action).toEqual(JSON.parse(p.actionJson));
  });
  it("chain-1337 refusal → the wallet signs exactly the shown approval, then the key signs the shown action once and is wiped", async () => {
    const { w, p, k, asked, sent, deps } = setup();
    const r = await signL1(p, w.address, w.address, k, deps);
    expect(r.via).toBe("one-time key");
    expect(asked).toEqual([p.typedJson, k.json]); // direct attempt first, then the approval shown in the panel
    expect(JSON.parse(sent[0]).action).toEqual(k.approve);
    expect(sent).toHaveLength(1); // only the approval: the order body is returned for the caller to send
    expect(JSON.parse(r.body).action).toEqual(JSON.parse(p.actionJson));
    expect(k.used).toBe(true);
    expect(k.wiped).toBe(true);
    // Used once: a second action cannot reuse it.
    await expect(signL1(p, w.address, w.address, k, deps)).rejects.toThrow(/already used/);
    expect(() => k.signOnce(p.typed)).toThrow(/already used/);
  });
  it("skipDirect (wallet known to refuse) asks for the approval only", async () => {
    const { w, p, k, asked, deps } = setup();
    await signL1(p, w.address, w.address, k, { ...deps, skipDirect: true });
    expect(asked).toEqual([k.json]);
  });
  it("refusals: another account approves, Hyperliquid refuses the approval, network changed, user declines, key already wiped", async () => {
    const other = wallet();
    let s = setup({ signer: other.key });
    await expect(signL1(s.p, s.w.address, s.w.address, s.k, s.deps)).rejects.toThrow(/not signed by the position's owner/);
    expect(s.sent).toEqual([]);
    expect(s.k.wiped && !s.k.used).toBe(true);

    s = setup({ approval: { k: "refused", reason: "x" } });
    await expect(signL1(s.p, s.w.address, s.w.address, s.k, s.deps)).rejects.toThrow(/did not accept/);
    expect(s.k.wiped && !s.k.used).toBe(true);

    s = setup({ chain: "0x1" });
    await expect(signL1(s.p, s.w.address, s.w.address, s.k, s.deps)).rejects.toThrow(/network changed/);
    expect(s.sent).toEqual([]);

    s = setup();
    const declined = { ...s.deps, walletSign: async () => Promise.reject(Object.assign(new Error("User rejected the request."), { code: 4001 })) };
    await expect(signL1(s.p, s.w.address, s.w.address, s.k, declined)).rejects.toThrow(/rejected/);
    expect(s.k.wiped).toBe(true);

    s = setup();
    s.k.wipe(); // sheet closed / tab hidden before signing
    await expect(signL1(s.p, s.w.address, s.w.address, s.k, s.deps)).rejects.toThrow(/Review again/);
    expect(s.sent).toEqual([]);

    s = setup();
    await expect(signL1(s.p, s.w.address, other.address, s.k, s.deps)).rejects.toThrow();
    expect(s.sent).toEqual([]);
  });
  it("without a key, a chain-1337 refusal surfaces as the wallet's error", async () => {
    const s = setup();
    await expect(signL1(s.p, s.w.address, s.w.address, null, s.deps)).rejects.toThrow(/must match the active chainId/);
  });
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

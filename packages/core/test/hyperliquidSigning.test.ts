// Hyperliquid signing (src/hyperliquid/act/sign.ts, msgpack.ts) against the official Python SDK's own test vectors:
// hyperliquid-dex/hyperliquid-python-sdk tests/signing_test.py (MIT, v0.24.1, read 2026-12-10). The key below is the
// SDK's published test key, not a wallet anyone uses.
import { describe, expect, it } from "vitest";
import { actionHash, addressOfKey, fromHex, l1TypedData, recoverAddress, signTyped, splitSignature, toHex, typedDataDigest, userTypedData, type Signature } from "../src/hyperliquid/act/sign.ts";
import { pack } from "../src/hyperliquid/act/msgpack.ts";
import { CLASS_TRANSFER_FIELDS as USD_CLASS_FIELDS } from "../src/hyperliquid/act/build.ts";

const KEY = fromHex("0x0123456789012345678901234567890123456789012345678901234567890123");
/** The SDK prints r and s with to_hex(int): no leading zeros. */
const trim = (h: string) => `0x${h.slice(2).replace(/^0+/, "")}`;
const l1 = (action: Parameters<typeof actionHash>[0], mainnet: boolean, vault: string | null = null, nonce = 0) => {
  const sig = signTyped(l1TypedData(actionHash(action, nonce, vault), mainnet), KEY);
  return { r: trim(sig.r), s: trim(sig.s), v: sig.v };
};
const order = (o: { a: number; p: string; s: string; t: unknown; c?: string }) => ({
  type: "order",
  orders: [{ a: o.a, b: true, p: o.p, s: o.s, r: false, t: o.t as never, ...(o.c ? { c: o.c } : null) }],
  grouping: "na",
});

describe("msgpack (Python msgpack.packb parity)", () => {
  it("encodes ints in their smallest form, strings as fixstr / str8, maps in insertion order", () => {
    expect(toHex(pack(0))).toBe("0x00");
    expect(toHex(pack(127))).toBe("0x7f");
    expect(toHex(pack(128))).toBe("0xcc80");
    expect(toHex(pack(65535))).toBe("0xcdffff");
    expect(toHex(pack(65536))).toBe("0xce00010000");
    expect(toHex(pack(2 ** 32))).toBe("0xcf0000000100000000");
    expect(toHex(pack(-1))).toBe("0xff");
    expect(toHex(pack(-33))).toBe("0xd0df");
    expect(toHex(pack(-1_000_000))).toBe("0xd2fff0bdc0");
    expect(toHex(pack("a".repeat(31)))).toMatch(/^0xbf/);
    expect(toHex(pack("a".repeat(32)))).toMatch(/^0xd920/);
    expect(toHex(pack({ b: 1, a: true }))).toBe("0x82a16201a161c3");
    expect(toHex(pack([null, false]))).toBe("0x92c0c2");
  });
  it("refuses floats and undefined", () => {
    expect(() => pack(0.5)).toThrow();
    expect(() => pack({ a: undefined } as never)).toThrow();
  });
});

describe("L1 action signing = SDK vectors", () => {
  it("phantom agent connectionId (test_phantom_agent_creation_matches_production)", () => {
    const a = order({ a: 4, p: "1670.1", s: "0.0147", t: { limit: { tif: "Ioc" } } });
    expect(toHex(actionHash(a, 1677777606040))).toBe("0x0fcbeda5ae3c4950a548021552a4fea2226858c4453571bf3f24ba017eac2908");
  });
  it("dummy action, mainnet and testnet", () => {
    const a = { type: "dummy", num: 100000000000 };
    expect(l1(a, true)).toEqual({ r: "0x53749d5b30552aeb2fca34b530185976545bb22d0b3ce6f62e31be961a59298", s: "0x755c40ba9bf05223521753995abb2f73ab3229be8ec921f350cb447e384d8ed8", v: 27 });
    expect(l1(a, false)).toEqual({ r: "0x542af61ef1f429707e3c76c5293c80d01f74ef853e34b76efffcb57e574f9510", s: "0x17b8b32f086e8cdede991f1e2c529f5dd5297cbe8128500e00cbaf766204a613", v: 28 });
  });
  it("order (Gtc), with and without cloid", () => {
    const a = order({ a: 1, p: "100", s: "100", t: { limit: { tif: "Gtc" } } });
    expect(l1(a, true)).toEqual({ r: "0xd65369825a9df5d80099e513cce430311d7d26ddf477f5b3a33d2806b100d78e", s: "0x2b54116ff64054968aa237c20ca9ff68000f977c93289157748a3162b6ea940e", v: 28 });
    expect(l1(a, false)).toEqual({ r: "0x82b2ba28e76b3d761093aaded1b1cdad4960b3af30212b343fb2e6cdfa4e3d54", s: "0x6b53878fc99d26047f4d7e8c90eb98955a109f44209163f52d8dc4278cbbd9f5", v: 27 });
    const c = order({ a: 1, p: "100", s: "100", t: { limit: { tif: "Gtc" } }, c: "0x00000000000000000000000000000001" });
    expect(l1(c, true)).toEqual({ r: "0x41ae18e8239a56cacbc5dad94d45d0b747e5da11ad564077fcac71277a946e3", s: "0x3c61f667e747404fe7eea8f90ab0e76cc12ce60270438b2058324681a00116da", v: 27 });
  });
  it("trigger order and scheduleCancel", () => {
    const t = order({ a: 1, p: "100", s: "100", t: { trigger: { isMarket: true, triggerPx: "103", tpsl: "sl" } } });
    expect(l1(t, true)).toEqual({ r: "0x98343f2b5ae8e26bb2587daad3863bc70d8792b09af1841b6fdd530a2065a3f9", s: "0x6b5bb6bb0633b710aa22b721dd9dee6d083646a5f8e581a20b545be6c1feb405", v: 27 });
    expect(l1({ type: "scheduleCancel", time: 123456789 }, true)).toEqual({ r: "0x609cb20c737945d070716dcc696ba030e9976fcf5edad87afa7d877493109d55", s: "0x16c685d63b5c7a04512d73f183b3d7a00da5406ff1f8aad33f8ae2163bab758b", v: 28 });
    expect(l1({ type: "createSubAccount", name: "example" }, false)).toEqual({ r: "0xa699e3ed5c2b89628c746d3298b5dc1cca604694c2c855da8bb8250ec8014a5b", s: "0x53f1b8153a301c72ecc655b1c315d64e1dcea3ee58921fd7507e35818fcc1584", v: 28 });
  });
  // The SDK's vault, subAccountTransfer, usdSend and withdraw vectors also passed (2026-12-10, docs/hyperliquid-actions.md)
  // but are not kept: they carry EVM addresses that are not synthetic (the app checks fixtures for real wallets). User-signed actions
  // are covered by the testnet check (docs/hyperliquid-actions.md "Testnet") and the round trip below.
});

describe("user-signed actions", () => {
  it("the domain chain is the action's signatureChainId; extra action fields are not signed", () => {
    const a = { type: "usdClassTransfer", signatureChainId: "0xa4b1", hyperliquidChain: "Mainnet", amount: "1", toPerp: true, nonce: 5 };
    const t = userTypedData("HyperliquidTransaction:UsdClassTransfer", USD_CLASS_FIELDS, a);
    expect(t.domain).toEqual({ name: "HyperliquidSignTransaction", version: "1", chainId: 42161, verifyingContract: "0x0000000000000000000000000000000000000000" });
    expect(typedDataDigest(t)).toEqual(typedDataDigest(userTypedData("HyperliquidTransaction:UsdClassTransfer", USD_CLASS_FIELDS, { ...a, type: "other" })));
    expect(toHex(typedDataDigest(t))).not.toBe(toHex(typedDataDigest(userTypedData("HyperliquidTransaction:UsdClassTransfer", USD_CLASS_FIELDS, { ...a, signatureChainId: "0x1" }))));
  });
});

describe("recovery and wallet signature parsing", () => {
  it("recovers the signer of a typed data digest", () => {
    const t = l1TypedData(actionHash({ type: "dummy", num: 1 }, 5), true);
    const sig = signTyped(t, KEY);
    expect(recoverAddress(typedDataDigest(t), sig)).toBe(addressOfKey(KEY));
    // A different message recovers a different address (how a tampered payload is caught).
    const other = typedDataDigest(l1TypedData(actionHash({ type: "dummy", num: 2 }, 5), true));
    expect(recoverAddress(other, sig)).not.toBe(addressOfKey(KEY));
  });
  it("splits a 65-byte wallet signature and normalises v", () => {
    const t = l1TypedData(actionHash({ type: "dummy", num: 1 }, 5), true);
    const sig = signTyped(t, KEY);
    const wire = `${sig.r}${sig.s.slice(2)}${(sig.v - 27).toString(16).padStart(2, "0")}`;
    const back: Signature = splitSignature(wire);
    expect(back).toEqual(sig);
    expect(() => splitSignature("0x1234")).toThrow();
    expect(() => splitSignature(`${sig.r}${sig.s.slice(2)}05`)).toThrow();
  });
});

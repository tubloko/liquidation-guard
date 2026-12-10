// Pure helpers behind the design layer: watchlist storage model, custom-RPC validation, chart re-binning, risk levels.
import { describe, expect, it } from "vitest";
import { addWallets, filterWallets, groupWallets, parseWatchlist, removeWallet, splitAddresses, updateWallet, WALLET_COLORS } from "@/lib/watchlist/store";
import { rpcHost, testRpc, validateRpcUrl } from "@/lib/settings/rpc";
import { niceMax, rebin } from "@/components/ui/bins";
import type { MarketMap } from "@kroklabs/core/map/schema";
import { syntheticKey } from "./synthetic";

// Synthetic wallets (test/synthetic.ts): two Jupiter fixture owners and a Phoenix trader.
const A = syntheticKey("jupiter/wallet-04");
const B = syntheticKey("jupiter/wallet-01");
const C = syntheticKey("phoenix/wallet-01");

describe("watchlist store", () => {
  it("adds without a limit, skips duplicates and invalid input, cycles colours", () => {
    let l = addWallets([], [A, B, A, "nope"], 1);
    expect(l.map((w) => w.address)).toEqual([A, B]);
    expect(l[1].color).toBe(WALLET_COLORS[1]);
    const many = Array.from({ length: 60 }, (_, i) => A.slice(0, -2) + String.fromCharCode(65 + (i % 8)) + "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"[i]);
    l = addWallets(l, many, 2);
    expect(l.length).toBeGreaterThan(50);
  });
  it("renames, groups, recolours and removes", () => {
    let l = addWallets([], [A, B, C], 1);
    l = updateWallet(l, A, { label: "  Main  ", group: "Mine" });
    l = updateWallet(l, B, { label: "x".repeat(99) });
    expect(l[0].label).toBe("Main");
    expect(l[1].label).toHaveLength(24);
    expect(groupWallets(l).map((g) => [g.group, g.wallets.length])).toEqual([[null, 2], ["Mine", 1]]);
    expect(filterWallets(l, "main").map((w) => w.address)).toEqual([A]);
    expect(filterWallets(l, C.slice(0, 4)).map((w) => w.address)).toEqual([C]);
    expect(removeWallet(l, A)).toHaveLength(2);
  });
  it("parses storage tolerantly", () => {
    expect(parseWatchlist("not json")).toEqual([]);
    expect(parseWatchlist(JSON.stringify({}))).toEqual([]);
    const l = parseWatchlist(JSON.stringify([{ address: A, label: "a", color: "red" }, { address: A }, { address: "bad" }, null]));
    expect(l).toHaveLength(1);
    expect(l[0].color).toBe(WALLET_COLORS[0]);
  });
  it("splits pasted text into valid and invalid tokens", () => {
    expect(splitAddresses(`${A}, ${B}\n${A} oops`)).toEqual({ valid: [A, B], invalid: ["oops"] });
  });
});

describe("custom RPC", () => {
  it("accepts https only, no credentials", () => {
    expect(validateRpcUrl(" https://rpc.example.com/key ")).toEqual({ ok: true, url: "https://rpc.example.com/key" });
    expect(validateRpcUrl("http://localhost:8899").ok).toBe(false);
    expect(validateRpcUrl("http://rpc.example.com").ok).toBe(false);
    expect(validateRpcUrl("https://user:pw@rpc.example.com").ok).toBe(false);
    expect(validateRpcUrl("javascript:alert(1)").ok).toBe(false);
    expect(validateRpcUrl("").ok).toBe(false);
  });
  it("shows the host only", () => {
    expect(rpcHost("https://rpc.example.com/v2/secret-key?api=1")).toBe("rpc.example.com");
  });
  it("tests a connection with getSlot", async () => {
    const ok = (async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 123 }))) as unknown as typeof fetch;
    expect(await testRpc("https://x", undefined, ok)).toMatchObject({ ok: true, slot: 123 });
    let n = 0;
    const capped = (async () => (n++ === 0 ? new Response(JSON.stringify({ result: 5 })) : new Response(JSON.stringify({ error: { message: "A maximum of 10 accounts is allowed" } }), { status: 403 }))) as unknown as typeof fetch;
    const c = await testRpc("https://x", undefined, capped);
    expect(c.ok && c.warning).toMatch(/90 accounts.*maximum of 10/);
    const denied = (async () => new Response("no", { status: 403 })) as unknown as typeof fetch;
    expect((await testRpc("https://x", undefined, denied)).ok).toBe(false);
    const down = (async () => { throw new TypeError("failed"); }) as unknown as typeof fetch;
    expect((await testRpc("https://x", undefined, down)).ok).toBe(false);
  });
});

describe("chart bins", () => {
  const map = { start: 100, step: 1, buckets: [[0, 10, 1, 0, 0], [1, 20, 2, 0, 0], [2, 0, 0, 5, 1], [9, 7, 1, 3, 1]] } as unknown as MarketMap;
  it("keeps sums when merging buckets for narrow screens", () => {
    const wide = rebin(map, 100, 110, 1000);
    expect(wide).toHaveLength(4);
    const narrow = rebin(map, 100, 110, 15); // 1.5 px per bucket -> merged in pairs
    expect(narrow.map((b) => [b.p0, b.p1, b.long, b.short])).toEqual([[100, 102, 30, 0], [102, 104, 0, 5], [108, 110, 7, 3]]);
    const sum = (bs: { long: number; short: number }[]) => bs.reduce((s, b) => s + b.long + b.short, 0);
    expect(sum(narrow)).toBe(sum(wide));
  });
  it("clips to the window and picks a nice axis maximum", () => {
    expect(rebin(map, 101, 103, 1000).map((b) => b.p0)).toEqual([101, 102]);
    expect([niceMax(0), niceMax(7), niceMax(23_000), niceMax(1_800_000)]).toEqual([1, 10, 25_000, 2_000_000]);
  });
});

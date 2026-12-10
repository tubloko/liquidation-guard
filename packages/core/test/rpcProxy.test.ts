import { describe, expect, it, vi } from "vitest";
import { checkReadParams, forward, MAX_RESPONSE_BYTES, PUBLIC_RPC, redactUpstream, upstreamChain, validate } from "../src/rpc/proxy.ts";
import { checkLendingScan, TOKEN_PROGRAM_ID } from "../src/rpc/lendingScans.ts";
import * as K from "../src/lending/kamino.ts";
import * as M from "../src/lending/marginfi.ts";
import * as J from "../src/lending/jlend.ts";
import { discoveryFilters as gmtFilters } from "../src/gmtrade/wallet.ts";
import { GMTRADE_PROGRAM, POSITION_DISC_B58 as GMT_DISC, POSITION_SIZE_SLICE as GMT_SLICE } from "../src/gmtrade/constants.ts";

const body = (method: string, params: unknown[] = []) => JSON.stringify({ jsonrpc: "2.0", id: 7, method, params });
const SECRET = "https://example-rpc.invalid/?api-key=SECRET123";

describe("/api/rpc allow-list", () => {
  it("rejects disallowed methods with 403", async () => {
    for (const m of ["sendTransaction", "getProgramAccounts", "requestAirdrop", "getSignaturesForAddress"]) {
      const r = await forward(body(m), undefined, vi.fn());
      expect(r.status).toBe(403);
    }
  });
  it("rejects batches, bad JSON, oversize bodies and >100 keys", () => {
    expect((validate("[" + body("getSlot") + "]") as any).res.status).toBe(403);
    expect((validate("{nope") as any).res.status).toBe(400);
    expect((validate("x".repeat(70_000)) as any).res.status).toBe(413);
    const keys = Array.from({ length: 101 }, () => "11111111111111111111111111111111");
    expect((validate(body("getMultipleAccounts", [keys])) as any).res.status).toBe(400);
  });
  it("upstream chain: env first (https only), then public", () => {
    expect(upstreamChain(undefined)).toEqual([PUBLIC_RPC]);
    expect(upstreamChain("  ")).toEqual([PUBLIC_RPC]);
    expect(upstreamChain("http://plain")).toEqual([PUBLIC_RPC]);
    expect(upstreamChain(SECRET)).toEqual([SECRET, PUBLIC_RPC]);
  });
  it("falls through to the public endpoint on 429/403/5xx/network error", async () => {
    for (const fail of [429, 403, 503, "throw"] as const) {
      const f = vi.fn(async (url: string) => {
        if (url === SECRET) {
          if (fail === "throw") throw new Error("ECONNRESET " + SECRET);
          return new Response("x", { status: fail });
        }
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 7, result: 42 }), { status: 200 });
      });
      const r = await forward(body("getSlot"), SECRET, f as any);
      expect(r.status).toBe(200);
      expect(JSON.parse(r.body).result).toBe(42);
      expect(f).toHaveBeenCalledTimes(2);
      expect(r.body + JSON.stringify(r.headers)).not.toContain("SECRET123");
    }
  });
  it("falls through on a misconfigured env URL: 401/404/405, HTML page, non-JSON-RPC JSON, provider key errors", async () => {
    const bad: [number, string][] = [
      [405, ""],
      [401, "{}"],
      [404, "not found"],
      [200, "<!doctype html><html></html>"],
      [200, JSON.stringify({ ok: true })],
      [200, JSON.stringify({ jsonrpc: "2.0", id: 7, error: { code: -32402, message: "invalid API key" } })],
      [200, JSON.stringify({ jsonrpc: "2.0", id: 7, error: { code: -32404, message: "IP not whitelisted" } })],
    ];
    for (const [status, text] of bad) {
      const f = vi.fn(async (url: string) =>
        url === SECRET ? new Response(text, { status }) : new Response(JSON.stringify({ jsonrpc: "2.0", id: 7, result: 42 }), { status: 200 }),
      );
      const r = await forward(body("getSlot"), SECRET, f as any);
      expect(JSON.parse(r.body).result).toBe(42);
      expect(f).toHaveBeenCalledTimes(2);
    }
  });
  it("a JSON-RPC program error from a working env URL is returned, not retried", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 7, error: { code: -32602, message: "invalid params" } }), { status: 200 }));
    const r = await forward(body("getSlot"), SECRET, f as any);
    expect(JSON.parse(r.body).error.code).toBe(-32602);
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("all upstreams failing -> error without any URL in the response", async () => {
    const f = vi.fn(async () => new Response("x", { status: 429 }));
    const r = await forward(body("getMultipleAccounts", [["11111111111111111111111111111111"], { encoding: "base64" }]), SECRET, f as any);
    expect(r.status).toBe(429);
    expect(r.body).not.toMatch(/https?:/);
  });
  it("forwards only the method/params/id (no extra fields)", async () => {
    const f = vi.fn(async (_u: string, init: RequestInit) => new Response(String(init.body), { status: 200 }));
    const r = await forward(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getSlot", params: [], evil: true }), undefined, f as any);
    expect(JSON.parse(r.body)).toEqual({ jsonrpc: "2.0", id: 1, method: "getSlot", params: [] });
  });
});

describe("/api/rpc transaction methods (add-collateral only)", async () => {
  const { readFixture } = await import("./helpers.ts");
  const { PublicKey, SystemProgram, TransactionMessage, VersionedTransaction } = await import("@solana/web3.js");
  const { buildAddCollateralTx } = await import("../src/tx/build.ts");
  const { parseMessage } = await import("../src/tx/wire.ts");
  const { b64ToBytes } = await import("../src/jupiter/bytes.ts");
  const fx = readFixture("sp2", "add-collateral.json");
  const s = fx.simulated.find((x: any) => x.inputMint.startsWith("EPj"));
  const ix = parseMessage(b64ToBytes(s.messageBase64)).instructions.find((i) => i.programId.startsWith("PERPH"))!;
  const a = ix.accounts.map((x) => x.pubkey);
  const good = buildAddCollateralTx({
    position: { owner: a[0], pool: a[3], address: a[4], custody: a[7], collateralCustody: a[8], side: s.side },
    inputMint: s.inputMint, amount: 1_000_000n, priceSlippage: BigInt(s.priceSlippage), counter: 1n, recentBlockhash: PublicKey.default.toBase58(),
  }).tx;
  const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");
  const SIM = { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" };

  it("simulateTransaction: accepts the add-collateral tx with sigVerify false", () => {
    expect(validate(body("simulateTransaction", [b64(good.serialize()), SIM])).ok).toBe(true);
  });
  it("simulateTransaction: refuses sigVerify true, extra config keys, wrong encoding", () => {
    for (const cfg of [{ ...SIM, sigVerify: true }, { ...SIM, innerInstructions: true }, { ...SIM, encoding: "base58" }])
      expect((validate(body("simulateTransaction", [b64(good.serialize()), cfg])) as any).res.status).toBe(403);
  });
  it("simulateTransaction / sendTransaction: refuse any other transaction (plain SOL transfer)", () => {
    const payer = new PublicKey(a[0]);
    const msg = new TransactionMessage({ payerKey: payer, recentBlockhash: PublicKey.default.toBase58(), instructions: [SystemProgram.transfer({ fromPubkey: payer, toPubkey: PublicKey.default, lamports: 1n })] }).compileToV0Message();
    const other = b64(new VersionedTransaction(msg).serialize());
    expect((validate(body("simulateTransaction", [other, SIM])) as any).res.status).toBe(403);
    expect((validate(body("sendTransaction", [other, { encoding: "base64" }])) as any).res.status).toBe(403);
  });
  it("sendTransaction: refuses an unsigned tx and skipPreflight", () => {
    expect((validate(body("sendTransaction", [b64(good.serialize()), { encoding: "base64" }])) as any).res.status).toBe(403);
    const signed = VersionedTransaction.deserialize(good.serialize());
    signed.signatures[0] = new Uint8Array(64).fill(7);
    expect(validate(body("sendTransaction", [b64(signed.serialize()), { encoding: "base64", preflightCommitment: "confirmed" }])).ok).toBe(true);
    expect((validate(body("sendTransaction", [b64(signed.serialize()), { encoding: "base64", skipPreflight: true }])) as any).res.status).toBe(403);
  });
});

describe("/api/rpc: account reads and upstream secrecy", () => {
  const K = "11111111111111111111111111111111";
  it("account reads need base64 and known config keys", () => {
    expect(checkReadParams("getMultipleAccounts", [[K], { encoding: "base64", commitment: "confirmed", minContextSlot: 5 }])).toBeNull();
    expect(checkReadParams("getAccountInfo", [K, { encoding: "base64" }])).toBeNull();
    expect(checkReadParams("getMultipleAccounts", [[K], { encoding: "jsonParsed" }])).toMatch(/base64/);
    expect(checkReadParams("getMultipleAccounts", [[K]])).toMatch(/required/);
    expect(checkReadParams("getMultipleAccounts", [["short"], { encoding: "base64" }])).toMatch(/keys/);
    expect(checkReadParams("getAccountInfo", [K, { encoding: "base64", filters: [] }])).toMatch(/not allowed/);
  });
  it("no x-upstream header; an upstream echoing its URL or key is redacted", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 7, error: { message: `bad key SECRET123 at ${SECRET}` } }), { status: 200 }));
    const r = await forward(body("getSlot"), SECRET, f as any);
    expect(r.headers["x-upstream"]).toBeUndefined();
    expect(r.body).not.toContain("SECRET123");
    expect(r.body).not.toContain("example-rpc.invalid");
    expect(redactUpstream("plain", "https://api.mainnet-beta.solana.com")).toBe("plain");
  });
});

describe("/api/rpc: per-wallet lending discovery scans (exact shapes only)", () => {
  const W = "11111111111111111111111111111112"; // an address-shaped placeholder (the system-program-like key + 1)
  const gpa = (program: string, filters: unknown[], slice: unknown = { offset: 0, length: 0 }, extra: Record<string, unknown> = {}) =>
    validate(body("getProgramAccounts", [program, { encoding: "base64", commitment: "confirmed", filters, ...(slice === null ? {} : { dataSlice: slice }), ...extra }]));
  const ok = (r: ReturnType<typeof validate>) => r.ok;
  const status = (r: ReturnType<typeof validate>) => (r.ok ? 200 : r.res.status);

  it("forwards the four discovery shapes src/lending/wallet.ts sends", () => {
    expect(ok(gpa(K.KLEND_PROGRAM, [{ dataSize: K.OBLIGATION_SIZE }, { memcmp: { offset: 64, bytes: W } }]))).toBe(true);
    expect(ok(gpa(K.KLEND_PROGRAM, [{ dataSize: K.RESERVE_SIZE }, { memcmp: { offset: 32, bytes: K.KAMINO_MAIN_MARKET } }], { offset: 128, length: 32 }))).toBe(true);
    expect(ok(gpa(M.MARGINFI_PROGRAM, [{ dataSize: M.ACCOUNT_SIZE }, { memcmp: { offset: 8, bytes: M.MARGINFI_GROUP } }, { memcmp: { offset: 40, bytes: W } }]))).toBe(true);
    expect(ok(gpa(J.JLEND_VAULTS_PROGRAM, [{ memcmp: { offset: 0, bytes: J.DISC.position } }, { memcmp: { offset: 14, bytes: W } }]))).toBe(true);
    expect(ok(validate(body("getTokenAccountsByOwner", [W, { programId: TOKEN_PROGRAM_ID }, { encoding: "base64", dataSlice: { offset: 0, length: 72 } }])))).toBe(true);
  });

  it("refuses any other program, filter set, encoding or slice", () => {
    const own = [{ dataSize: K.OBLIGATION_SIZE }, { memcmp: { offset: 64, bytes: W } }];
    expect(status(gpa("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", own))).toBe(403); // other program
    expect(status(gpa(K.KLEND_PROGRAM, [{ dataSize: K.OBLIGATION_SIZE }]))).toBe(403); // whole program scan
    expect(status(gpa(K.KLEND_PROGRAM, [{ dataSize: K.OBLIGATION_SIZE }, { memcmp: { offset: 63, bytes: W } }]))).toBe(403); // shifted offset
    expect(status(gpa(K.KLEND_PROGRAM, [...own, { memcmp: { offset: 0, bytes: W } }]))).toBe(403); // extra filter
    expect(status(gpa(K.KLEND_PROGRAM, [{ dataSize: K.OBLIGATION_SIZE }, { memcmp: { offset: 64, bytes: "not-an-address" } }]))).toBe(403);
    expect(status(gpa(K.KLEND_PROGRAM, [{ dataSize: K.RESERVE_SIZE }, { memcmp: { offset: 32, bytes: W } }], { offset: 128, length: 32 }))).toBe(403); // another market's reserves
    expect(status(gpa(K.KLEND_PROGRAM, own, null))).toBe(403); // no slice: full accounts
    expect(status(gpa(K.KLEND_PROGRAM, own, { offset: 0, length: 73 }))).toBe(403); // slice too long
    expect(status(gpa(K.KLEND_PROGRAM, own, { offset: 0, length: 0 }, { withContext: true }))).toBe(403); // unknown config key
    expect(status(validate(body("getProgramAccounts", [K.KLEND_PROGRAM, { encoding: "jsonParsed", filters: own, dataSlice: { offset: 0, length: 0 } }])))).toBe(403);
    expect(status(validate(body("getTokenAccountsByOwner", [W, { programId: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" }, { encoding: "base64", dataSlice: { offset: 0, length: 72 } }])))).toBe(403); // Token-2022
    expect(status(validate(body("getTokenAccountsByOwner", [W, { mint: W }, { encoding: "base64", dataSlice: { offset: 0, length: 72 } }])))).toBe(403);
    expect(status(validate(body("getTokenAccountsByOwner", [W, { programId: TOKEN_PROGRAM_ID }, { encoding: "base64" }])))).toBe(403); // no slice
    expect(checkLendingScan("getProgramAccounts", [K.KLEND_PROGRAM])).toMatch(/expected/);
  });

  it("forwards the GMTrade position listing of src/gmtrade/wallet.ts and nothing wider", () => {
    expect(ok(gpa(GMTRADE_PROGRAM, gmtFilters(W), GMT_SLICE))).toBe(true);
    const [size, disc, owner] = gmtFilters(W);
    expect(status(gpa(GMTRADE_PROGRAM, [size, disc], GMT_SLICE))).toBe(403); // every position of the program
    expect(status(gpa(GMTRADE_PROGRAM, [size, owner], GMT_SLICE))).toBe(403); // no discriminator
    expect(status(gpa(GMTRADE_PROGRAM, [{ dataSize: 9176 }, disc, owner], GMT_SLICE))).toBe(403); // markets
    expect(status(gpa(GMTRADE_PROGRAM, [size, { memcmp: { offset: 0, bytes: W } }, owner], GMT_SLICE))).toBe(403); // other discriminator
    expect(status(gpa(GMTRADE_PROGRAM, [size, disc, { memcmp: { offset: 88, bytes: W } }], GMT_SLICE))).toBe(403); // by market, not owner
    expect(status(gpa(GMTRADE_PROGRAM, gmtFilters(W), null))).toBe(403); // full accounts
    expect(status(gpa(GMTRADE_PROGRAM, gmtFilters(W), { offset: 0, length: 680 }))).toBe(403);
    expect(status(gpa(GMTRADE_PROGRAM, gmtFilters(W), { offset: 56, length: 32 }))).toBe(403); // slice pinned to size_in_usd
    expect(status(gpa(GMTRADE_PROGRAM, gmtFilters(W), { offset: 216, length: 0 }))).toBe(403);
    expect(GMT_DISC).toBe((disc as { memcmp: { bytes: string } }).memcmp.bytes);
  });

});

describe("/api/rpc: response cap", () => {
  const W = "11111111111111111111111111111112";
  it(`an answer over ${MAX_RESPONSE_BYTES / 1024 / 1024} MB is refused, not buffered, and not retried on the next upstream`, async () => {
    const gpaBody = body("getTokenAccountsByOwner", [W, { programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" }, { encoding: "base64", dataSlice: { offset: 0, length: 72 } }]);
    // streamed without content-length
    let pulled = 0;
    const stream = () =>
      new ReadableStream<Uint8Array>({
        pull(c) {
          pulled++;
          c.enqueue(new Uint8Array(256 * 1024));
        },
      });
    const f = vi.fn(async () => new Response(stream(), { status: 200 }));
    const r = await forward(gpaBody, SECRET, f as unknown as typeof fetch);
    expect(r.status).toBe(413);
    expect(JSON.parse(r.body).error.message).toBe("response too large");
    expect(f).toHaveBeenCalledTimes(1);
    expect(pulled).toBeLessThan(12);
    // declared by content-length
    const g = vi.fn(async () => new Response("x", { status: 200, headers: { "content-length": String(MAX_RESPONSE_BYTES + 1) } }));
    expect((await forward(gpaBody, undefined, g as unknown as typeof fetch)).status).toBe(413);
    // a normal answer passes
    const ok = vi.fn(async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 7, result: { value: [] } }), { status: 200 }));
    expect((await forward(gpaBody, undefined, ok as unknown as typeof fetch)).status).toBe(200);
  });
});

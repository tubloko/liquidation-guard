// /api/rpc edge gate (lib/rpc/edgeGuard.ts): origin, per-IP token buckets, body size, request costs. The method and
// parameter allow-list itself is the open core's (packages/core/test/rpcProxy.test.ts).
import { describe, expect, it } from "vitest";
import { allowedOrigins, clientIp, costOf, gate, isAllowedOrigin, readCapped, requestOrigin, TokenBucket, BURST, REFILL_PER_S, SCAN_BURST, SCAN_COST, SCAN_REFILL_PER_S, TX_COST } from "../lib/rpc/edgeGuard";

const body = (method: string, params: unknown[] = []) => JSON.stringify({ jsonrpc: "2.0", id: 7, method, params });

// ---- H4: origin, rate limit, size cap, no upstream leaks ----------------------------------------------------------

const req = (headers: Record<string, string>, b = body("getSlot")) => new Request("https://x.invalid/api/rpc", { method: "POST", headers, body: b });

describe("/api/rpc gate: origin", () => {
  const allowed = allowedOrigins({ VERCEL_URL: "solana-liquidation-guard-abc123-team.vercel.app", RPC_ALLOWED_ORIGINS: "https://guard.example.org/" });
  it("allows production, project previews, VERCEL_* hosts, extra origins and localhost", () => {
    for (const o of [
      "https://solana-liquidation-guard.vercel.app",
      "https://solana-liquidation-guard-git-main-tubloko.vercel.app",
      "https://solana-liquidation-guard-abc123-team.vercel.app",
      "https://guard.example.org",
      "http://localhost:3000",
      "http://127.0.0.1:3100",
    ])
      expect(isAllowedOrigin(o, allowed)).toBe(true);
  });
  it("refuses other sites, look-alikes and http production", () => {
    for (const o of ["https://evil.example", "https://solana-liquidation-guard.vercel.app.evil.example", "https://evilsolana-liquidation-guard.vercel.app", "http://solana-liquidation-guard.vercel.app", "https://other-app.vercel.app", "http://localhost.evil.example"])
      expect(isAllowedOrigin(o, allowed)).toBe(false);
  });
  it("falls back to Referer; neither present = refused", async () => {
    expect(requestOrigin(new Headers({ referer: "http://localhost:3000/w/abc" }))).toBe("http://localhost:3000");
    expect(requestOrigin(new Headers({ origin: "null" }))).toBeNull();
    const lim = new TokenBucket();
    expect(await gate(req({}), {}, lim)).toMatchObject({ ok: false, status: 403 });
    expect(await gate(req({ origin: "https://evil.example" }), {}, lim)).toMatchObject({ ok: false, status: 403 });
    expect(await gate(req({ origin: "https://solana-liquidation-guard.vercel.app" }), {}, lim)).toMatchObject({ ok: true });
  });
});

describe("/api/rpc gate: per-IP token bucket", () => {
  it(`allows a burst of ${BURST}, then 429 with retry-after; refills at ${REFILL_PER_S}/s; IPs are independent`, () => {
    const b = new TokenBucket();
    for (let i = 0; i < BURST; i++) expect(b.take("1.1.1.1", 1, 0)).toBe(0);
    expect(b.take("1.1.1.1", 1, 0)).toBeGreaterThan(0);
    expect(b.take("2.2.2.2", 1, 0)).toBe(0);
    expect(b.take("1.1.1.1", 1, 1000)).toBe(0); // 2 tokens back after 1 s
  });
  it("transactions cost more than reads", () => {
    expect(costOf(body("sendTransaction", ["x", {}]))).toBe(TX_COST);
    expect(costOf(body("simulateTransaction", ["x", {}]))).toBe(TX_COST);
    expect(costOf(body("getSlot"))).toBe(1);
  });
  it("gate applies the limit per x-forwarded-for client", async () => {
    const b = new TokenBucket(3, 1);
    const h = { origin: "http://localhost:3000", "x-forwarded-for": "9.9.9.9, 10.0.0.1" };
    for (let i = 0; i < 3; i++) expect((await gate(req(h), {}, b, 0)).ok).toBe(true);
    const r = await gate(req(h), {}, b, 0);
    expect(r).toMatchObject({ ok: false, status: 429 });
    expect((r as any).headers["retry-after"]).toBe("1");
    expect(clientIp(new Headers(h))).toBe("9.9.9.9");
  });
  it("evicts idle buckets instead of growing without bound", () => {
    const b = new TokenBucket(5, 1, 100);
    for (let i = 0; i < 1000; i++) b.take(`ip${i}`, 1, i * 10_000);
    expect(b.size).toBeLessThanOrEqual(100);
  });
});

describe("/api/rpc gate: body size", () => {
  it("rejects by content-length before reading, and caps streamed bodies", async () => {
    const big = "x".repeat(70_000);
    expect(await readCapped(req({ "content-length": "70000" }, big))).toBeNull();
    const stream = new ReadableStream({ start(c) { for (let i = 0; i < 20; i++) c.enqueue(new TextEncoder().encode("y".repeat(5000))); c.close(); } });
    const r2 = new Request("https://x.invalid", { method: "POST", body: stream, duplex: "half" } as RequestInit);
    expect(await readCapped(r2)).toBeNull();
    expect(await readCapped(req({}, body("getSlot")))).toBe(body("getSlot"));
    expect(await gate(req({ origin: "http://localhost:3000" }, big), {}, new TokenBucket())).toMatchObject({ ok: false, status: 413 });
  });
});

describe("/api/rpc: per-wallet lending discovery scans", () => {
  it("a discovery scan costs 3 tokens (between a read and a transaction)", () => {
    expect(costOf(body("getProgramAccounts", []))).toBe(SCAN_COST);
    expect(costOf(body("getTokenAccountsByOwner", []))).toBe(SCAN_COST);
    expect(SCAN_COST).toBeGreaterThan(1);
    expect(SCAN_COST).toBeLessThan(TX_COST);
  });
});

describe("/api/rpc: costs from the parsed method, a scan budget", () => {
  const W = "11111111111111111111111111111112";
  const escaped = (m: string) => `{"jsonrpc":"2.0","id":1,"method":"${m.replace(/A/g, "\\u0041").replace(/T/g, "\\u0054")}","params":[]}`;
  it("JSON escapes in the method name do not lower its cost (the limiter reads what validate reads)", () => {
    expect(JSON.parse(escaped("getProgramAccounts")).method).toBe("getProgramAccounts");
    expect(escaped("getProgramAccounts")).not.toContain("getProgramAccounts");
    expect(costOf(escaped("getProgramAccounts"))).toBe(SCAN_COST);
    expect(costOf(escaped("getTokenAccountsByOwner"))).toBe(SCAN_COST);
    expect(costOf(escaped("sendTransaction"))).toBe(TX_COST);
    expect(costOf(escaped("simulateTransaction"))).toBe(TX_COST);
    expect(costOf("{not json")).toBe(1);
  });
  it(`scans have their own per-IP budget (${SCAN_BURST} at once, then ${SCAN_REFILL_PER_S * 60}/min), reads are not affected`, async () => {
    const general = new TokenBucket(10_000, 100);
    const scans = new TokenBucket(SCAN_BURST, SCAN_REFILL_PER_S);
    const h = { origin: "http://localhost:3000", "x-forwarded-for": "7.7.7.7" };
    const scanReq = () => new Request("http://x/api/rpc", { method: "POST", headers: h, body: escaped("getProgramAccounts") });
    const readReq = () => new Request("http://x/api/rpc", { method: "POST", headers: h, body: body("getSlot") });
    for (let i = 0; i < SCAN_BURST; i++) expect((await gate(scanReq(), {}, general, 0, scans)).ok).toBe(true);
    const r = await gate(scanReq(), {}, general, 0, scans);
    expect(r).toMatchObject({ ok: false, status: 429, message: "scan rate limit" });
    expect((await gate(readReq(), {}, general, 0, scans)).ok).toBe(true);
    // 60 s later: 15 more
    let ok = 0;
    for (let i = 0; i < 30; i++) if ((await gate(scanReq(), {}, general, 60_000, scans)).ok) ok++;
    expect(ok).toBe(15);
  });
});

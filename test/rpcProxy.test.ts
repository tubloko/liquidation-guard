import { describe, expect, it, vi } from "vitest";
import { forward, PUBLIC_RPC, upstreamChain, validate } from "../lib/rpc/proxy";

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
  it("all upstreams failing -> error without any URL in the response", async () => {
    const f = vi.fn(async () => new Response("x", { status: 429 }));
    const r = await forward(body("getMultipleAccounts", [["11111111111111111111111111111111"]]), SECRET, f as any);
    expect(r.status).toBe(429);
    expect(r.body).not.toMatch(/https?:/);
  });
  it("forwards only the method/params/id (no extra fields)", async () => {
    const f = vi.fn(async (_u: string, init: RequestInit) => new Response(String(init.body), { status: 200 }));
    const r = await forward(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getSlot", params: [], evil: true }), undefined, f as any);
    expect(JSON.parse(r.body)).toEqual({ jsonrpc: "2.0", id: 1, method: "getSlot", params: [] });
  });
});

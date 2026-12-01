// H2: status after signing is derived only from confirmed/finalized chain data; idempotency record per position.
import { describe, expect, it } from "vitest";
import { classify, initialFacts, isTerminal, withAccountRead, type Facts, type PostSignState, type SigObs } from "../lib/tx/status";
import { blockingRequest, clearPending, loadPending, savePending, type KV, type PendingRequest } from "../lib/tx/pending";
import { pollOnce, sendOutcome, watchRequest, type ChainReader } from "../lib/tx/flow";
import { RpcError } from "../lib/rpc/client";

const BEFORE = 100_000_000n; // $100
const LVBH = 1_000;
const confirmed = (slot = 50): SigObs => ({ found: true, err: null, status: "confirmed", slot });
const f0 = (patch: Partial<Facts> = {}): Facts => ({ ...initialFacts(LVBH, BEFORE, "accepted"), ...patch });

describe("classify: never claims more than the chain shows", () => {
  it("before any read: sending while the broadcast is in flight, submitted after", () => {
    expect(classify(initialFacts(LVBH, BEFORE)).k).toBe("sending");
    expect(classify(f0()).k).toBe("submitted");
  });
  it("signature not found and blockhash not yet expired: still submitted (not 'escrow', not 'failed')", () => {
    expect(classify(f0({ sig: { found: false }, finalizedHeight: LVBH })).k).toBe("submitted");
  });
  it("expired only when the FINALIZED height passed lastValidBlockHeight and the signature was never found", () => {
    expect(classify(f0({ sig: { found: false }, finalizedHeight: LVBH + 1 })).k).toBe("expired");
    // height known but no signature read yet: not expired
    expect(classify(f0({ finalizedHeight: LVBH + 1 })).k).toBe("submitted");
  });
  it("processed-only status is not confirmation", () => {
    expect(classify(f0({ sig: { found: true, err: null, status: "processed", slot: 9 } })).k).toBe("submitted");
  });
  it("landed with an error = failed (fee only)", () => {
    const s = classify(f0({ sig: { found: true, err: { InstructionError: [2, { Custom: 1 }] }, status: "confirmed", slot: 9 } }));
    expect(s.k).toBe("failed");
  });
  it("confirmed: pending keeper until accounts at >= tx slot show a result", () => {
    expect(classify(f0({ sig: confirmed() })).k).toBe("pending-keeper");
  });
  it("filled only when the position's collateral rose, read at or after the tx slot", () => {
    let f = f0({ sig: confirmed(50) });
    f = withAccountRead(f, { contextSlot: 49, collateral: BEFORE + 5_000_000n, requestExists: false }); // older slot: ignored
    expect(classify(f).k).toBe("pending-keeper");
    f = withAccountRead(f, { contextSlot: 51, collateral: BEFORE + 5_000_000n, requestExists: false });
    expect(classify(f)).toEqual({ k: "filled", before: 100, after: 105 });
  });
  it("H2.2: request missing once right after confirmation (lagging node) is NOT 'returned'", () => {
    let f = f0({ sig: confirmed(50) });
    f = withAccountRead(f, { contextSlot: 50, collateral: BEFORE, requestExists: false });
    expect(classify(f).k).toBe("pending-keeper");
    f = withAccountRead(f, { contextSlot: 52, collateral: BEFORE, requestExists: false });
    expect(classify(f).k).toBe("closed-unfilled");
  });
  it("request seen, then gone with unchanged collateral = closed-unfilled", () => {
    let f = f0({ sig: confirmed(50) });
    f = withAccountRead(f, { contextSlot: 50, collateral: BEFORE, requestExists: true });
    expect(classify(f).k).toBe("pending-keeper");
    f = withAccountRead(f, { contextSlot: 53, collateral: BEFORE, requestExists: false });
    expect(classify(f).k).toBe("closed-unfilled");
  });
  it("H2.3: a stale 'before' cannot fake a fill: equal collateral stays pending", () => {
    const f = withAccountRead(f0({ sig: confirmed(50) }), { contextSlot: 60, collateral: BEFORE, requestExists: true });
    expect(classify(f).k).toBe("pending-keeper");
  });
  it("read failures without a known status = unknown (never success)", () => {
    expect(classify(f0({ readFailed: true }))).toEqual({ k: "unknown", reason: expect.stringMatching(/cannot read/) });
  });
  it("preflight refusal: checking until expiry, then expired with the reason", () => {
    const refused = { refused: "Transaction simulation failed" };
    expect(classify(f0({ send: refused, sig: { found: false }, finalizedHeight: LVBH })).k).toBe("refused-checking");
    expect(classify(f0({ send: refused, sig: { found: false }, finalizedHeight: LVBH + 5 }))).toEqual({ k: "expired", refused: refused.refused });
    // ...but if the chain shows it confirmed anyway, the chain wins
    expect(classify(f0({ send: refused, sig: confirmed() })).k).toBe("pending-keeper");
  });
  it("terminal states", () => {
    const t = (k: string) => isTerminal({ k } as PostSignState);
    expect(["filled", "closed-unfilled", "failed", "expired"].every(t)).toBe(true);
    expect(["sending", "submitted", "pending-keeper", "unknown", "refused-checking"].some(t)).toBe(false);
  });
  it("sendOutcome: JSON-RPC error = refused; network/HTTP error = no answer", () => {
    expect(sendOutcome(new RpcError("sendTransaction: Transaction simulation failed", 200, -32002))).toEqual({ refused: "Transaction simulation failed" });
    expect(sendOutcome(new RpcError("sendTransaction: network error"))).toBe("no-answer");
    expect(sendOutcome(new Error("x"))).toBe("no-answer");
  });
});

class MemKV implements KV {
  m = new Map<string, string>();
  getItem = (k: string) => this.m.get(k) ?? null;
  setItem = (k: string, v: string) => void this.m.set(k, v);
  removeItem = (k: string) => void this.m.delete(k);
}
const rec = (p: Partial<PendingRequest> = {}): PendingRequest => ({
  v: 1, position: "Pos1111111111111111111111111111111111111111", owner: "Own", signature: "Sig", positionRequest: "Req", positionRequestAta: "ReqAta",
  lastValidBlockHeight: LVBH, collateralBefore: BEFORE.toString(), amount: "10 USDC", createdAt: 0, ...p,
});

describe("idempotency record (per position, localStorage)", () => {
  it("blocks a second deposit for the same position until cleared; other positions are free", () => {
    const kv = new MemKV();
    expect(blockingRequest(rec().position, kv)).toBeNull();
    expect(savePending(rec(), kv)).toBe(true);
    expect(blockingRequest(rec().position, kv)?.signature).toBe("Sig");
    expect(blockingRequest("Other", kv)).toBeNull();
    clearPending(rec().position, kv);
    expect(blockingRequest(rec().position, kv)).toBeNull();
  });
  it("ignores corrupt records and reports storage failures", () => {
    const kv = new MemKV();
    kv.setItem("lg:pending-add:v1:X", "{not json");
    expect(loadPending("X", kv)).toBeNull();
    const broken: KV = { getItem: () => null, setItem: () => { throw new Error("quota"); }, removeItem: () => {} };
    expect(savePending(rec(), broken)).toBe(false);
    expect(savePending(rec(), null)).toBe(false);
  });
});

/** Scripted chain: each poll consumes the next entry. */
function fakeReader(script: { sig?: SigObs | "throw"; height?: number; acct?: { contextSlot: number; collateral: bigint | null; requestExists: boolean } }[]): ChainReader {
  let i = -1;
  const cur = () => script[Math.min(i, script.length - 1)];
  return {
    sigStatus: async () => {
      i++;
      const s = cur().sig;
      if (s === "throw" || s === undefined) throw new Error("rpc down");
      return s;
    },
    finalizedHeight: async () => cur().height ?? 0,
    accounts: async () => {
      const a = cur().acct;
      if (!a) throw new Error("rpc down");
      return a;
    },
  };
}

async function run(reader: ChainReader, send?: Promise<unknown>) {
  const states: string[] = [];
  const saved: string[] = [];
  let cleared = 0;
  const final = await watchRequest({
    rec: rec(), send, reader, pollMs: () => 0, onState: (s) => states.push(s.k),
    store: { save: (r) => saved.push(r.last!), clear: () => cleared++ },
  });
  return { final, states, saved, cleared };
}

describe("watchRequest end to end (fake chain)", () => {
  it("submitted -> pending keeper -> filled; record cleared only at the end", async () => {
    const r = await run(
      fakeReader([
        { sig: { found: false }, height: 10 },
        { sig: confirmed(50), acct: { contextSlot: 50, collateral: BEFORE, requestExists: true } },
        { sig: confirmed(50), acct: { contextSlot: 55, collateral: BEFORE + 10_000_000n, requestExists: false } },
      ]),
      Promise.resolve("Sig"),
    );
    expect(r.final).toEqual({ k: "filled", before: 100, after: 110 });
    expect(r.states).toContain("pending-keeper");
    expect(r.states).not.toContain("closed-unfilled");
    expect(r.cleared).toBe(1);
    expect(r.saved).toContain("pending-keeper");
  });
  it("RPC outage shows unknown, then recovers; never terminal while unknown", async () => {
    const r = await run(
      fakeReader([{ sig: "throw" }, { sig: "throw" }, { sig: { found: false }, height: LVBH + 1 }]),
      Promise.resolve("Sig"),
    );
    expect(r.states.slice(1, 3)).toEqual(["unknown", "unknown"]);
    expect(r.final.k).toBe("expired");
  });
  it("preflight refusal waits for expiry before saying nothing moved", async () => {
    const r = await run(
      fakeReader([{ sig: { found: false }, height: 5 }, { sig: { found: false }, height: LVBH + 1 }]),
      Promise.reject(new RpcError("sendTransaction: Transaction simulation failed: insufficient funds", 200, -32002)),
    );
    expect(r.states).toContain("refused-checking");
    expect(r.final).toEqual({ k: "expired", refused: "Transaction simulation failed: insufficient funds" });
  });
  it("resumed record (no send): first state comes from the chain, not from a guess", async () => {
    const r = await run(fakeReader([{ sig: confirmed(7), acct: { contextSlot: 8, collateral: BEFORE + 1n, requestExists: false } }]));
    expect(r.states).toEqual(["filled"]);
  });
  it("pollOnce reads accounts with the tx slot only after confirmation", async () => {
    const calls: number[] = [];
    const reader: ChainReader = {
      sigStatus: async () => confirmed(77),
      finalizedHeight: async () => { throw new Error("should not be called"); },
      accounts: async (_p, _r, min) => (calls.push(min), { contextSlot: 77, collateral: BEFORE, requestExists: true }),
    };
    const f = await pollOnce(f0(), rec(), reader);
    expect(calls).toEqual([77]);
    expect(f.requestSeen).toBe(true);
  });
});

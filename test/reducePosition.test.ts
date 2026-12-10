// Tracking a signed Jupiter reduce in the app (lib/tx/status.ts, lib/tx/pending.ts, lib/tx/flow.ts): filled /
// closed-unfilled from chain reads, the reader's tracked field, and the per-position pending records. The builder,
// guard, relay check, signed-bytes check and settlement math are the open core's (packages/core/test/reducePosition.test.ts).
import { describe, expect, it } from "vitest";
import { classify, initialFacts, withAccountRead, type Facts } from "../lib/tx/status";
import { blockingRequest, clearPending, loadPending, pendingKey, savePending, type KV, type PendingRequest } from "../lib/tx/pending";
import { pollOnce, trackOf, type ChainReader } from "../lib/tx/flow";
import { syntheticKey } from "./synthetic";

const OWNER = syntheticKey("reduce/owner-1");

describe("tracking a signed reduce", () => {
  const BEFORE = 1_000_000_000n;
  const confirmed = (slot = 50) => ({ found: true as const, err: null, status: "confirmed" as const, slot });
  const f0 = (patch: Partial<Facts> = {}): Facts => ({ ...initialFacts(1000, BEFORE, "accepted", "down"), ...patch });
  it("filled only when the size fell, read at or after the tx slot", () => {
    let f = f0({ sig: confirmed() });
    f = withAccountRead(f, { contextSlot: 49, value: 750_000_000n, requestExists: false });
    expect(classify(f).k).toBe("pending-keeper");
    f = withAccountRead(f, { contextSlot: 51, value: 750_000_000n, requestExists: false });
    expect(classify(f)).toEqual({ k: "filled", before: 1000, after: 750 });
  });
  it("a size increase is not a fill of a reduce; request gone with the size unchanged = closed-unfilled", () => {
    let f = withAccountRead(f0({ sig: confirmed() }), { contextSlot: 50, value: BEFORE + 1n, requestExists: true });
    expect(classify(f).k).toBe("pending-keeper");
    f = withAccountRead(f, { contextSlot: 52, value: BEFORE, requestExists: false });
    expect(classify(f).k).toBe("closed-unfilled");
  });
  it("size 0 afterwards is not claimed as our fill", () => {
    const f = withAccountRead(f0({ sig: confirmed() }), { contextSlot: 51, value: 0n, requestExists: false });
    expect(classify(f).k).toBe("unknown");
  });
  it("the reader tracks sizeUsd for a reduce record and collateralUsd for an add record", async () => {
    const fields: string[] = [];
    const reader: ChainReader = {
      sigStatus: async () => confirmed(),
      finalizedHeight: async () => 0,
      accounts: async (_p, _r, _s, field) => (fields.push(String(field)), { contextSlot: 60, value: 1n, requestExists: true }),
    };
    await pollOnce(f0(), { signature: "S", position: "P", positionRequest: "R", kind: "reduce" }, reader);
    await pollOnce(f0(), { signature: "S", position: "P", positionRequest: "R" }, reader);
    expect(fields).toEqual(["sizeUsd", "collateralUsd"]);
    expect(trackOf({ kind: "reduce" })).toEqual({ field: "sizeUsd", direction: "down", toZero: false });
  });
  it("pending records: separate keys per kind, either kind blocks a new request", () => {
    const m = new Map<string, string>();
    const kv: KV = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
    const rec: PendingRequest = { v: 1, kind: "reduce", position: "P", owner: OWNER, signature: "Sig", positionRequest: "R", positionRequestAta: "RA", lastValidBlockHeight: 9, collateralBefore: "1", amount: "$250 of size", createdAt: 0 };
    expect(savePending(rec, kv)).toBe(true);
    expect([...m.keys()]).toEqual([pendingKey("P", "reduce")]);
    expect(loadPending("P", kv)).toBeNull(); // the add slot is empty
    expect(loadPending("P", kv, "reduce")?.signature).toBe("Sig");
    expect(blockingRequest("P", kv)?.kind).toBe("reduce");
    clearPending("P", kv, "reduce");
    expect(blockingRequest("P", kv)).toBeNull();
  });
});

describe("tracking a whole close", () => {
  it("tracking a whole close: filled only at size 0", () => {
    const BEFORE = 1_000_000_000n;
    const confirmed = { found: true as const, err: null, status: "confirmed" as const, slot: 50 };
    const f0 = { ...initialFacts(1000, BEFORE, "accepted", "down", true), sig: confirmed };
    expect(classify(withAccountRead(f0, { contextSlot: 51, value: 0n, requestExists: false }))).toEqual({ k: "filled", before: 1000, after: 0 });
    expect(classify(withAccountRead(f0, { contextSlot: 51, value: 400_000_000n, requestExists: false })).k).toBe("unknown");
    let f = withAccountRead(f0, { contextSlot: 51, value: BEFORE, requestExists: true });
    f = withAccountRead(f, { contextSlot: 52, value: BEFORE, requestExists: false });
    expect(classify(f).k).toBe("closed-unfilled");
    expect(trackOf({ kind: "reduce", entire: true })).toEqual({ field: "sizeUsd", direction: "down", toZero: true });
  });
});

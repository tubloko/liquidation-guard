// Kamino actions in the app (lib/kamino/flow.ts): the sheet's prediction over a fresh read, the post-sign status and the
// pending record. The builder, guard, structural check and math are the open core's (packages/core/test/kaminoActions.test.ts).
import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { readFixture } from "./helpers";
import { syntheticKey } from "./synthetic";
import { b64ToBytes } from "@kroklabs/core/jupiter/bytes";
import { parseReserveRefs, type ReserveRefs } from "@kroklabs/core/kamino/accounts";
import { U64_MAX } from "@kroklabs/core/kamino/constants";
import { metrics } from "@kroklabs/core/kamino/math";
import { readObligation } from "@kroklabs/core/kamino/read";
import { KAMINO_MAIN_MARKET } from "@kroklabs/core/lending/kamino";
import { classifyK, clearKPending, loadKPending, saveKPending, predict } from "../lib/kamino/flow";

const fx = readFixture("kamino-actions", "reserves.json") as { reserves: Record<string, { address: string; data: string }> };
const bytesOf = (k: string) => b64ToBytes(fx.reserves[k].data);
const R = Object.fromEntries(Object.entries(fx.reserves).map(([k, v]) => [k, parseReserveRefs(v.address, b64ToBytes(v.data))])) as Record<"SOL" | "USDC" | "JitoSOL" | "PYUSD", ReserveRefs>;
const OWNER = syntheticKey("kamino/owner-01");
const OBLIGATION = syntheticKey("kamino/obligation-01");

/** A synthetic 3344-byte obligation: deposits (reserve, cTokens), borrows (reserve, borrowed amount in base units). */
function obligationBytes(o: { owner?: string; deposits: [string, bigint][]; borrows: [string, bigint][]; group?: number }): Uint8Array {
  const b = new Uint8Array(3344);
  const dv = new DataView(b.buffer);
  b.set(new PublicKey(KAMINO_MAIN_MARKET).toBytes(), 32);
  b.set(new PublicKey(o.owner ?? OWNER).toBytes(), 64);
  o.deposits.forEach(([r, c], k) => {
    b.set(new PublicKey(r).toBytes(), 96 + 136 * k);
    dv.setBigUint64(96 + 136 * k + 32, c, true);
  });
  o.borrows.forEach(([r, amt], k) => {
    const at = 1208 + 200 * k;
    b.set(new PublicKey(r).toBytes(), at);
    const sf = amt << 60n;
    dv.setBigUint64(at + 88, sf & ((1n << 64n) - 1n), true);
    dv.setBigUint64(at + 96, sf >> 64n, true);
  });
  b[2285] = o.group ?? 0;
  return b;
}

describe("prediction over a fresh read", () => {
  it("fresh read of a synthetic obligation over real reserves (cached prices) gives consistent predictions", async () => {
    const ob = obligationBytes({ deposits: [[R.JitoSOL.address, 10_000_000_000n]], borrows: [[R.USDC.address, 500_000_000n]] });
    const accounts = new Map<string, Uint8Array>([[OBLIGATION, ob], [KAMINO_MAIN_MARKET, new Uint8Array(4000)], ...Object.keys(fx.reserves).map((k) => [fx.reserves[k].address, bytesOf(k)] as [string, Uint8Array])]);
    const f = await readObligation(OBLIGATION, async (keys) => keys.map((k) => accounts.get(k) ?? null));
    expect(f.state.debt[0].amount).toBeCloseTo(500, 6);
    const before = metrics(f.state);
    const after = predict(f, "repay", R.USDC.address, 100_000_000n);
    expect(after.buffer!).toBeGreaterThan(before.buffer!);
    expect(predict(f, "repay", R.USDC.address, U64_MAX).weightedDebt).toBe(0);
  });
});

describe("after signing", () => {
  it("confirmed without error = done; errors fail; expiry only after the blockhash is gone", () => {
    const f = { send: "accepted" as const, lastValidBlockHeight: 100, readFailed: false };
    expect(classifyK({ ...f, sig: { found: true, err: null, status: "confirmed" } }).k).toBe("confirmed");
    expect(classifyK({ ...f, sig: { found: true, err: { InstructionError: [7, { Custom: 6003 }] }, status: "confirmed" } }).k).toBe("failed");
    expect(classifyK({ ...f, sig: { found: false }, finalizedHeight: 99 }).k).toBe("submitted");
    expect(classifyK({ ...f, sig: { found: false }, finalizedHeight: 101 }).k).toBe("expired");
    expect(classifyK({ ...f, send: { refused: "x" } }).k).toBe("refused-checking");
  });
  it("one pending record per obligation, cleared explicitly", () => {
    const m = new Map<string, string>();
    const kv = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
    expect(saveKPending({ v: 1, obligation: OBLIGATION, owner: OWNER, signature: "s".repeat(64), lastValidBlockHeight: 5, label: "Repay 1 USDC", createdAt: 1 }, kv)).toBe(true);
    expect(loadKPending(OBLIGATION, kv)?.label).toBe("Repay 1 USDC");
    clearKPending(OBLIGATION, kv);
    expect(loadKPending(OBLIGATION, kv)).toBeNull();
  });
});

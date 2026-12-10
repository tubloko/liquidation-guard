// marginfi actions in the app (lib/marginfi/flow.ts): the sheet's prediction, the legs it refuses and why, the post-sign
// status and the pending record. Builder, guard, structural check, fresh read and math: the open core's tests
// (packages/core/test/marginfiActions.test.ts). Banks and oracles: the recorded main-group protocol accounts.
import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { readFixture } from "./helpers";
import { syntheticKey } from "./synthetic";
import { b64ToBytes } from "@kroklabs/core/jupiter/bytes";
import * as M from "@kroklabs/core/lending/marginfi";
import { metrics } from "@kroklabs/core/kamino/math";
import { parseAccountRefs, parseBankRefs, type BankRefs } from "@kroklabs/core/marginfi/accounts";
import { MARGINFI_MAIN_GROUP, MARGINFI_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from "@kroklabs/core/marginfi/constants";
import { readAccount, type Gmo } from "@kroklabs/core/marginfi/read";
import { TOKEN_PROGRAM_ID } from "@kroklabs/core/tx/constants";
import { classifyM, clearMPending, loadMPending, predict, repayDust, saveMPending, unsupported } from "../lib/marginfi/flow";

const fx = readFixture("lending", "marginfi.json") as { solBank: string; banks: Record<string, string>; oracles: Record<string, string>; cases: { account: string; expected: { A: number; L: number } }[] };
const bankBytes = (k: string) => b64ToBytes(fx.banks[k]);
const B = Object.fromEntries(Object.keys(fx.banks).map((k) => [k, parseBankRefs(k, bankBytes(k))])) as Record<string, BankRefs>;
const bankBy = (mint: string) => Object.values(B).find((b) => b.mint === mint)!;
const USDC = bankBy("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const OWNER = syntheticKey("marginfi/owner-01");
const ACCOUNT = syntheticKey("marginfi/account-01");

/** A synthetic 2312-byte MarginfiAccount: main group, `owner`, the balance slots of a recorded case. */
function accountBytes(slots: Uint8Array, owner = OWNER, group = MARGINFI_MAIN_GROUP): Uint8Array {
  const b = new Uint8Array(M.ACCOUNT_SIZE);
  b.set(new PublicKey(group).toBytes(), 8);
  b.set(new PublicKey(owner).toBytes(), 40);
  b.set(slots, M.ACCOUNT_SLICE.offset);
  return b;
}
const caseBytes = (i: number, owner = OWNER) => accountBytes(b64ToBytes(fx.cases[i].account), owner);
/** A case whose account has a USDC debt (the guard / builder tests repay it). */
const usdcCase = fx.cases.findIndex((c) => parseAccountRefs(ACCOUNT, accountBytes(b64ToBytes(c.account))).balances.some((x) => x.bank === USDC.address && x.liabShares > 0.0001));


/** The recorded banks / oracles as a chain, with synthetic accounts and SPL Token mints (owner program only). */
function chain(accounts: Record<string, Uint8Array>): Gmo {
  const mints = new Set(Object.values(B).map((b) => b.mint));
  return async (keys) =>
    keys.map((k) => {
      if (accounts[k]) return { data: accounts[k], owner: MARGINFI_PROGRAM_ID };
      if (fx.banks[k]) return { data: bankBytes(k), owner: MARGINFI_PROGRAM_ID };
      if (fx.oracles[k]) return { data: b64ToBytes(fx.oracles[k]), owner: "oracle" };
      if (mints.has(k)) return { data: new Uint8Array(82), owner: TOKEN_PROGRAM_ID };
      return null;
    });
}

describe("prediction and refusals (lib/marginfi/flow.ts)", () => {
  it("repay all clears the leg; the dust is one liability share", async () => {
    const f = await readAccount(ACCOUNT, chain({ [ACCOUNT]: caseBytes(usdcCase) }));
    const before = metrics(f.state);
    expect(predict(f, "repay", USDC.address, "all").weightedDebt).toBeLessThan(before.weightedDebt);
    expect(predict(f, "repay", USDC.address, "all").debtUsd).toBeCloseTo(before.debtUsd - f.state.debt.find((l) => l.reserve === USDC.address)!.amount * f.state.debt.find((l) => l.reserve === USDC.address)!.price, 6);
    expect(repayDust(f, USDC.address)).toBeGreaterThan(1n);
  });

  it("legs that cannot be acted on here say why", async () => {
    const f = await readAccount(ACCOUNT, chain({ [ACCOUNT]: caseBytes(usdcCase) }));
    expect(unsupported(f, "repay", USDC.address)).toBeNull();
    expect(unsupported(f, "deposit", USDC.address)).toMatch(/No collateral/);
    const integ = { ...f, banks: new Map([...f.banks].map(([k, v]) => [k, k === USDC.address ? { ...v, assetTag: 3 } : v])) };
    expect(unsupported(integ, "repay", USDC.address)).toMatch(/Kamino, Drift, Solend or Jupiter Lend/);
    const frozen = { ...f, account: { ...f.account, flags: 1n << 6n } };
    expect(unsupported(frozen, "repay", USDC.address)).toMatch(/locked/);
    const paused = { ...f, banks: new Map([...f.banks].map(([k, v]) => [k, { ...v, operationalState: 0 }])) };
    expect(unsupported(paused, "repay", USDC.address)).toMatch(/paused/);
    const fee = { ...f, mints: new Map([[USDC.mint, { tokenProgram: TOKEN_2022_PROGRAM_ID, transferFee: true }]]) };
    expect(unsupported(fee, "repay", USDC.address)).toMatch(/transfer fee/);
  });

});

describe("after signing", () => {
  it("confirmed without error = done; errors fail; expiry only after the blockhash is gone", () => {
    const f = { send: "accepted" as const, lastValidBlockHeight: 100, readFailed: false };
    expect(classifyM({ ...f, sig: { found: true, err: null, status: "confirmed" } }).k).toBe("confirmed");
    expect(classifyM({ ...f, sig: { found: true, err: { InstructionError: [2, { Custom: 6022 }] }, status: "confirmed" } }).k).toBe("failed");
    expect(classifyM({ ...f, sig: { found: false }, finalizedHeight: 99 }).k).toBe("submitted");
    expect(classifyM({ ...f, sig: { found: false }, finalizedHeight: 101 }).k).toBe("expired");
    expect(classifyM({ ...f, send: { refused: "x" } }).k).toBe("refused-checking");
  });
  it("one pending record per account, cleared explicitly", () => {
    const m = new Map<string, string>();
    const kv = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
    expect(saveMPending({ v: 1, account: ACCOUNT, owner: OWNER, signature: "s".repeat(64), lastValidBlockHeight: 5, label: "Repay 1 USDC", createdAt: 1 }, kv)).toBe(true);
    expect(loadMPending(ACCOUNT, kv)?.label).toBe("Repay 1 USDC");
    clearMPending(ACCOUNT, kv);
    expect(loadMPending(ACCOUNT, kv)).toBeNull();
  });
});

// marginfi repay / add-collateral (lib/marginfi/*): discriminators, bank / account offsets, the builder's instruction
// structure against marginfi's own mainnet transactions, the guard and the /api/rpc structural check refusing tampered
// transactions, the leg model against the Borrow positions row's rule, the prediction and the post-sign status.
// Banks and oracles: the recorded main-group protocol accounts of test/fixtures/lending/marginfi.json; marginfi
// accounts and their authority are synthetic.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ComputeBudgetProgram, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { readFixture } from "./helpers";
import { syntheticKey } from "./synthetic";
import { b64ToBytes } from "../lib/jupiter/bytes";
import * as M from "../lib/lending/marginfi";
import { depositForBuffer, metrics, repayForBuffer } from "../lib/kamino/math";
import { ACCOUNT_AT, healthAccounts, healthCache, parseAccountRefs, parseBankRefs, riskKeys, DEFAULT_KEY, type BankRefs } from "../lib/marginfi/accounts";
import { actionData, ataFor, buildMarginfiActionTx, liquidityVaultPda } from "../lib/marginfi/build";
import { MARGINFI_MAIN_GROUP, MARGINFI_PROGRAM_ID, MDISC, TOKEN_2022_PROGRAM_ID } from "../lib/marginfi/constants";
import { assertMarginfiIntent, type MarginfiIntent } from "../lib/marginfi/guard";
import { checkMarginfiStructure } from "../lib/marginfi/structural";
import { classifyM, clearMPending, loadMPending, predict, repayDust, saveMPending, unsupported } from "../lib/marginfi/flow";
import { debtBaseUnits, hasTransferFee, predictAfter, readAccount, type Gmo } from "../lib/marginfi/read";
import { validate } from "../lib/rpc/proxy";
import { bytesToB64, parseTransaction } from "../lib/tx/wire";
import { TOKEN_PROGRAM_ID, WSOL_MINT } from "../lib/tx/constants";
import { verifySignedBytes } from "../lib/tx/signed";

const fx = readFixture("lending", "marginfi.json") as { solBank: string; banks: Record<string, string>; oracles: Record<string, string>; cases: { account: string; expected: { A: number; L: number } }[] };
const bankBytes = (k: string) => b64ToBytes(fx.banks[k]);
const B = Object.fromEntries(Object.keys(fx.banks).map((k) => [k, parseBankRefs(k, bankBytes(k))])) as Record<string, BankRefs>;
const bankBy = (mint: string) => Object.values(B).find((b) => b.mint === mint)!;
const USDC = bankBy("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const SOL = B[fx.solBank];
const OWNER = syntheticKey("marginfi/owner-01");
const OTHER = syntheticKey("marginfi/owner-02");
const ACCOUNT = syntheticKey("marginfi/account-01");
const BH = syntheticKey("marginfi/blockhash");
const disc = (n: string) => Array.from(createHash("sha256").update(`global:${n}`).digest().subarray(0, 8));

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
const acct = () => parseAccountRefs(ACCOUNT, caseBytes(usdcCase));

describe("marginfi interface facts", () => {
  it("discriminators are sha256('global:<name>')[0..8]", () => {
    expect(Array.from(MDISC.repay)).toEqual(disc("lending_account_repay"));
    expect(Array.from(MDISC.deposit)).toEqual(disc("lending_account_deposit"));
    expect(Array.from(MDISC.pulseHealth)).toEqual(disc("lending_account_pulse_health"));
  });

  it("bank offsets: main group, mint and decimals as the row's decoder, liquidity vault = PDA ['liquidity_vault', bank]", () => {
    for (const [k, r] of Object.entries(B)) {
      const m = M.parseBank(k, bankBytes(k));
      expect(r.group).toBe(MARGINFI_MAIN_GROUP);
      expect(r.mint).toBe(m.mint);
      expect(r.decimals).toBe(m.decimals);
      expect(r.liquidityVault).toBe(liquidityVaultPda(k));
      expect(r.operationalState).toBe(1); // Operational
      expect([0, 1, 2]).toContain(r.assetTag);
      expect(r.oracleKeys.filter(Boolean)).toEqual(m.oracleKeys);
    }
    expect(SOL.assetTag).toBe(1); // ASSET_TAG_SOL
  });

  it("account offsets: group, authority, the same balances as the row's decoder; health cache at 1840", () => {
    const b = caseBytes(0);
    const a = parseAccountRefs(ACCOUNT, b);
    expect(a.group).toBe(MARGINFI_MAIN_GROUP);
    expect(a.authority).toBe(OWNER);
    expect(a.balances.map(({ bank, assetShares, liabShares }) => ({ bank, assetShares, liabShares }))).toEqual(M.parseAccount(b).balances);
    // health cache: asset / liability maintenance values (I80F48), flags (engine + oracle OK)
    const h = ACCOUNT_AT.healthCache;
    const dv = new DataView(b.buffer);
    dv.setBigInt64(h + 32 + 6, 200n, true); // 200 x 2^48 / 2^48 = 200 (bytes 6.. of the i128 = value << 48)
    dv.setBigInt64(h + 48 + 6, 150n, true);
    dv.setUint32(h + 104, 1 | 2 | 4, true);
    const hc = healthCache(b);
    expect(hc.assetMaint).toBe(200);
    expect(hc.liabMaint).toBe(150);
    expect(hc.buffer).toBeCloseTo(0.25, 12);
    dv.setUint32(h + 104, 1 | 2, true); // oracle not OK: no buffer
    expect(healthCache(b).buffer).toBeNull();
  });
});

describe("builder: the shape marginfi's own app sends (7 accounts, observed on mainnet 2026-12-09)", () => {
  const msgOf = (tx: VersionedTransaction) => parseTransaction(tx.serialize()).message;
  const names = (tx: VersionedTransaction) => checkMarginfiStructure(msgOf(tx)).kinds.map((k) => k.kind);

  it("repay part of a USDC debt: CU limit + price, lending_account_repay(amount, Some(false)), nothing else", () => {
    const { tx, source, cuLimit } = buildMarginfiActionTx({ kind: "repay", owner: OWNER, account: acct(), bank: USDC, tokenProgram: TOKEN_PROGRAM_ID, amount: 1_500_000n, recentBlockhash: BH });
    expect(names(tx)).toEqual(["cuLimit", "cuPrice", "repay"]);
    expect(cuLimit).toBe(100_000);
    const m = msgOf(tx);
    const ix = m.instructions[2];
    expect(ix.accounts.map((a) => [a.pubkey, a.isWritable, a.isSigner])).toEqual([
      [MARGINFI_MAIN_GROUP, false, false], [ACCOUNT, true, false], [OWNER, true, true], [USDC.address, true, false], [source, true, false], [USDC.liquidityVault, true, false], [TOKEN_PROGRAM_ID, false, false],
    ]);
    expect(source).toBe(ataFor(USDC.mint, OWNER));
    expect(Array.from(ix.data)).toEqual([...disc("lending_account_repay"), 0x60, 0xe3, 0x16, 0, 0, 0, 0, 0, 1, 0]);
  });

  it("repay all: repay_all = Some(true); deposit: deposit_up_to_limit = None", () => {
    expect(Array.from(actionData("repay", 5n, true)).slice(8)).toEqual([5, 0, 0, 0, 0, 0, 0, 0, 1, 1]);
    expect(Array.from(actionData("deposit", 5n)).slice(8)).toEqual([5, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(() => buildMarginfiActionTx({ kind: "deposit", owner: OWNER, account: acct(), bank: USDC, tokenProgram: TOKEN_PROGRAM_ID, amount: 1n, repayAll: true, recentBlockhash: BH })).toThrow();
  });

  it("SOL: wSOL account created, funded and synced before, closed back after", () => {
    const { tx, source } = buildMarginfiActionTx({ kind: "deposit", owner: OWNER, account: acct(), bank: SOL, tokenProgram: TOKEN_PROGRAM_ID, amount: 2_000_000n, recentBlockhash: BH });
    expect(names(tx)).toEqual(["cuLimit", "cuPrice", "ataCreateIdempotent", "systemTransfer", "syncNative", "deposit", "closeAccount"]);
    const s = checkMarginfiStructure(msgOf(tx));
    expect(s.wrap).toEqual({ lamports: 2_000_000n });
    expect(s.source).toBe(ataFor(WSOL_MINT, OWNER));
    expect(s.cuLimit).toBe(130_000);
  });

  it("Token-2022: the mint follows the 7 accounts, read-only", () => {
    const t22 = { ...USDC, address: syntheticKey("marginfi/t22-bank"), mint: syntheticKey("marginfi/t22-mint") };
    t22.liquidityVault = liquidityVaultPda(t22.address);
    const { tx } = buildMarginfiActionTx({ kind: "repay", owner: OWNER, account: acct(), bank: t22, tokenProgram: TOKEN_2022_PROGRAM_ID, amount: 10n, recentBlockhash: BH });
    const s = checkMarginfiStructure(msgOf(tx));
    expect(s.mint).toBe(t22.mint);
    expect(s.actionIx.accounts).toHaveLength(8);
    expect(s.actionIx.accounts[7].isWritable).toBe(false);
    expect(s.source).toBe(ataFor(t22.mint, OWNER, TOKEN_2022_PROGRAM_ID));
  });
});

describe("guard and /api/rpc refuse anything else", () => {
  const a = acct();
  const intent: MarginfiIntent = { wallet: OWNER, kind: "repay", account: a, bank: USDC, tokenProgram: TOKEN_PROGRAM_ID, amount: 1_500_000n, repayAll: false };
  const good = () => buildMarginfiActionTx({ ...intent, owner: OWNER, recentBlockhash: BH }).tx;
  const decompile = (tx: VersionedTransaction) => TransactionMessage.decompile(tx.message).instructions;
  const recompile = (tx: VersionedTransaction, edit: (ixs: TransactionInstruction[]) => TransactionInstruction[], payer = OWNER) =>
    new VersionedTransaction(new TransactionMessage({ payerKey: new PublicKey(payer), recentBlockhash: BH, instructions: edit(decompile(tx)) }).compileToV0Message());
  const sim = { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", accounts: { encoding: "base64", addresses: [ACCOUNT] } };
  const relay = (tx: VersionedTransaction) => validate(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "simulateTransaction", params: [bytesToB64(tx.serialize()), sim] })).ok;

  it("the untouched transaction passes the guard and /api/rpc", () => {
    expect(() => assertMarginfiIntent(good().serialize(), intent)).not.toThrow();
    expect(relay(good())).toBe(true);
  });

  it("a different amount, the repay-all flag flipped, another wallet or the wrong kind is refused", () => {
    expect(() => assertMarginfiIntent(good().serialize(), { ...intent, amount: 99n })).toThrow(/amount/);
    expect(() => assertMarginfiIntent(good().serialize(), { ...intent, repayAll: true })).toThrow(/repay-all/);
    expect(() => assertMarginfiIntent(good().serialize(), { ...intent, wallet: OTHER })).toThrow(/authority/);
    expect(() => assertMarginfiIntent(good().serialize(), { ...intent, kind: "deposit" })).toThrow();
  });

  it("tokens from another account or to another vault, another bank or another group are refused", () => {
    const swap = (i: number, k: string) => recompile(good(), (ixs) => ((ixs[2].keys[i] = { ...ixs[2].keys[i], pubkey: new PublicKey(k) }), ixs));
    expect(() => assertMarginfiIntent(swap(4, ataFor(USDC.mint, OTHER)).serialize(), intent)).toThrow(/your own token account/);
    expect(() => assertMarginfiIntent(swap(5, syntheticKey("marginfi/evil-vault")).serialize(), intent)).toThrow(/liquidity vault/);
    expect(() => assertMarginfiIntent(swap(3, SOL.address).serialize(), intent)).toThrow(/another bank/);
    const otherGroup = swap(0, syntheticKey("marginfi/other-group"));
    expect(() => assertMarginfiIntent(otherGroup.serialize(), intent)).toThrow(/main group/);
    expect(relay(otherGroup)).toBe(false);
    // a bank whose stored vault is not its PDA
    expect(() => assertMarginfiIntent(good().serialize(), { ...intent, bank: { ...USDC, liquidityVault: syntheticKey("marginfi/evil-vault") } })).toThrow(/liquidity vault/);
  });

  it("an extra transfer, a borrow / withdraw / pulse instruction or an unknown program is refused by the guard and by /api/rpc", () => {
    const extra = recompile(good(), (ixs) => [...ixs, SystemProgram.transfer({ fromPubkey: new PublicKey(OWNER), toPubkey: new PublicKey(OTHER), lamports: 1n })]);
    expect(() => assertMarginfiIntent(extra.serialize(), intent)).toThrow(/sequence|System/);
    expect(relay(extra)).toBe(false);
    for (const name of ["lending_account_borrow", "lending_account_withdraw", "lending_account_pulse_health"]) {
      const t = recompile(good(), (ixs) => ((ixs[2].data = Buffer.from([...disc(name), ...ixs[2].data.subarray(8)])), ixs));
      expect(() => checkMarginfiStructure(parseTransaction(t.serialize()).message), name).toThrow(/not lending_account_repay or lending_account_deposit/);
      expect(relay(t), name).toBe(false);
    }
    const foreign = recompile(good(), (ixs) => [...ixs, new TransactionInstruction({ programId: new PublicKey(syntheticKey("marginfi/evil-program")), keys: [], data: Buffer.alloc(0) })]);
    expect(relay(foreign)).toBe(false);
  });

  it("an extra writable account, a second signer or caps above the limits are refused", () => {
    const writable = recompile(good(), (ixs) => ((ixs[2].keys[6] = { ...ixs[2].keys[6], isWritable: true }), ixs));
    expect(relay(writable)).toBe(false);
    const big = recompile(good(), (ixs) => [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...ixs.slice(1)]);
    expect(() => checkMarginfiStructure(parseTransaction(big.serialize()).message)).toThrow(/compute unit limit/);
    const pricey = recompile(good(), (ixs) => [ixs[0], ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000_000 }), ...ixs.slice(2)]);
    expect(relay(pricey)).toBe(false);
    const otherPayer = recompile(good(), (ixs) => ixs, OTHER);
    expect(relay(otherPayer)).toBe(false);
  });

  it("signed bytes: identical message passes, a wallet-modified one is refused", () => {
    const tx = good();
    const msg = tx.message.serialize();
    const sig = new Uint8Array(64).fill(7);
    expect(verifySignedBytes(new Uint8Array([1, ...sig, ...msg]), msg, (b) => assertMarginfiIntent(b, intent)).signature.length).toBeGreaterThan(40);
    const other = recompile(tx, (ixs) => [ComputeBudgetProgram.setComputeUnitLimit({ units: 150_000 }), ...ixs.slice(1)]).message.serialize();
    expect(() => verifySignedBytes(new Uint8Array([1, ...sig, ...other]), msg, (b) => assertMarginfiIntent(b, intent))).toThrow(/different transaction/);
  });
});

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

describe("fresh read and prediction (the Borrow positions row's rule)", () => {
  it("weighted collateral and debt equal the row's decoder (A and L, confidence and e-mode applied) for every recorded case", async () => {
    for (const [i, c] of fx.cases.entries()) {
      const key = syntheticKey(`marginfi/account-case-${i + 1}`);
      const f = await readAccount(key, chain({ [key]: caseBytes(i) }));
      const m = metrics(f.state);
      expect(Math.abs(m.weightedCollateral / c.expected.A - 1), `case ${i + 1} A`).toBeLessThan(1e-9);
      expect(Math.abs(m.weightedDebt / c.expected.L - 1), `case ${i + 1} L`).toBeLessThan(1e-9);
      expect(f.mints.get(USDC.mint)?.tokenProgram ?? TOKEN_PROGRAM_ID).toBe(TOKEN_PROGRAM_ID);
    }
  });

  it("only the main group, only marginfi-owned accounts", async () => {
    const other = accountBytes(b64ToBytes(fx.cases[0].account), OWNER, syntheticKey("marginfi/other-group"));
    await expect(readAccount(ACCOUNT, chain({ [ACCOUNT]: other }))).rejects.toThrow(/main group/);
    await expect(readAccount(ACCOUNT, async () => [{ data: caseBytes(0), owner: TOKEN_PROGRAM_ID }])).rejects.toThrow(/Not a marginfi account/);
  });

  it("repay / deposit for a target buffer land on it; repay all clears the leg; a deposit adds (price - conf) x weight", async () => {
    const f = await readAccount(ACCOUNT, chain({ [ACCOUNT]: caseBytes(usdcCase) }));
    const before = metrics(f.state);
    const target = Math.min(0.9, (before.buffer ?? 0) + 0.05);
    expect(usdcCase).toBeGreaterThanOrEqual(0);
    const r = repayForBuffer(f.state, USDC.address, target);
    expect(r.short).toBeFalsy();
    expect(predictAfter(f, "repay", USDC.address, r.tokens).buffer).toBeCloseTo(target, 9);
    expect(predict(f, "repay", USDC.address, "all").weightedDebt).toBeLessThan(before.weightedDebt);
    expect(predict(f, "repay", USDC.address, "all").debtUsd).toBeCloseTo(before.debtUsd - f.state.debt.find((l) => l.reserve === USDC.address)!.amount * f.state.debt.find((l) => l.reserve === USDC.address)!.price, 6);
    const col = f.state.collateral[0];
    const d = depositForBuffer(f.state, col.reserve, target);
    expect(predictAfter(f, "deposit", col.reserve, d.tokens).buffer).toBeCloseTo(target, 9);
    const one = predictAfter(f, "deposit", col.reserve, 1);
    expect(one.weightedCollateral - before.weightedCollateral).toBeCloseTo(col.price * col.weight, 6);
    // the exact debt in base units rounds up; dust: one liability share
    const debt = debtBaseUnits(f, USDC.address);
    expect(Number(debt)).toBeGreaterThanOrEqual(f.state.debt.find((l) => l.reserve === USDC.address)!.amount * 1e6);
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

  it("Token-2022 transfer fee: found in the TLV extensions, zero fee ignored", () => {
    const mint = (bps: number) => {
      const b = new Uint8Array(166 + 4 + 108);
      b[165] = 1; // AccountType::Mint
      const dv = new DataView(b.buffer);
      dv.setUint16(166, 1, true); // TransferFeeConfig
      dv.setUint16(168, 108, true);
      dv.setUint16(170 + 106, bps, true); // newer fee bps
      return b;
    };
    expect(hasTransferFee(mint(25))).toBe(true);
    expect(hasTransferFee(mint(0))).toBe(false);
    expect(hasTransferFee(new Uint8Array(82))).toBe(false);
  });
});

describe("health accounts (simulation script's pulse_health)", () => {
  it("banks in descending byte order, each with its risk keys per oracle setup", () => {
    const banks = Object.values(B);
    const keys = healthAccounts(banks);
    const order = banks.map((b) => b.address).sort((x, y) => Buffer.compare(Buffer.from(new PublicKey(y).toBytes()), Buffer.from(new PublicKey(x).toBytes())));
    expect(keys.filter((k) => B[k])).toEqual(order);
    expect(riskKeys(USDC)).toEqual([USDC.address, USDC.oracleKeys[0]]);
    const lst = banks.find((b) => b.oracleSetup === 22)!; // PythLST: + stake pool
    expect(riskKeys(lst)).toEqual([lst.address, lst.oracleKeys[0], lst.oracleKeys[1]]);
    const staked = { ...USDC, assetTag: 2, oracleKeys: [USDC.oracleKeys[0], syntheticKey("m/mint"), syntheticKey("m/stake"), null, null] };
    expect(riskKeys(staked)).toEqual([USDC.address, USDC.oracleKeys[0], syntheticKey("m/mint"), syntheticKey("m/stake"), DEFAULT_KEY]);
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

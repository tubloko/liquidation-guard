// Kamino repay / add-collateral (lib/kamino/*): discriminators, account offsets against Kamino's own mainnet
// transactions, the builder's instruction structure, the guard and the /api/rpc structural check refusing tampered
// transactions, the target-buffer math and the post-sign status. Reserve bytes: test/fixtures/kamino-actions
// (protocol accounts, scripts/record-kamino-action-fixtures.ts); obligations and owners are synthetic.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ComputeBudgetProgram, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { readFixture } from "./helpers";
import { syntheticKey } from "./synthetic";
import { b64ToBytes } from "../lib/jupiter/bytes";
import { OBLIGATION_AT, obligationValues, parseObligationRefs, parseReserveRefs, type ReserveRefs } from "../lib/kamino/accounts";
import { actionIx, ataFor, buildKaminoActionTx, marketAuthority, obligationFarmState, refreshOrder } from "../lib/kamino/build";
import { DEPOSIT_V2_ACCOUNTS, FARMS_PROGRAM_ID, KDISC, KLEND_PROGRAM_ID, REPAY_V2_ACCOUNTS, SYSVAR_INSTRUCTIONS_ID, TOKEN_2022_PROGRAM_ID, U64_MAX } from "../lib/kamino/constants";
import { assertKaminoIntent, type KaminoIntent } from "../lib/kamino/guard";
import { afterDeposit, afterRepay, depositForBuffer, metrics, repayForBuffer, toBaseUnitsCeil, type KState } from "../lib/kamino/math";
import { checkKaminoStructure } from "../lib/kamino/structural";
import { classifyK, clearKPending, loadKPending, saveKPending, predict } from "../lib/kamino/flow";
import { readObligation } from "../lib/kamino/read";
import { KAMINO_MAIN_MARKET } from "../lib/lending/kamino";
import { validate } from "../lib/rpc/proxy";
import { parseTransaction, bytesToB64 } from "../lib/tx/wire";
import { TOKEN_PROGRAM_ID, WSOL_MINT } from "../lib/tx/constants";
import { verifySignedBytes } from "../lib/tx/signed";

const fx = readFixture("kamino-actions", "reserves.json") as { reserves: Record<string, { address: string; data: string }> };
const bytesOf = (k: string) => b64ToBytes(fx.reserves[k].data);
const R = Object.fromEntries(Object.entries(fx.reserves).map(([k, v]) => [k, parseReserveRefs(v.address, b64ToBytes(v.data))])) as Record<"SOL" | "USDC" | "JitoSOL" | "PYUSD", ReserveRefs>;
const OWNER = syntheticKey("kamino/owner-01");
const OTHER = syntheticKey("kamino/owner-02");
const OBLIGATION = syntheticKey("kamino/obligation-01");
const BH = syntheticKey("kamino/blockhash");
const reserves = new Map(Object.values(R).map((r) => [r.address, r]));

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
const ob1 = () => parseObligationRefs(OBLIGATION, obligationBytes({ deposits: [[R.JitoSOL.address, 10_000_000_000n], [R.SOL.address, 2_000_000_000n]], borrows: [[R.USDC.address, 500_000_000n], [R.PYUSD.address, 100_000_000n]] }));

const names = (m: ReturnType<typeof parseTransaction>["message"]) => checkKaminoStructure(m).kinds.map((k) => k.kind);
const b64 = (u: Uint8Array) => bytesToB64(u);

describe("klend interface facts", () => {
  it("discriminators are sha256('global:<name>')[0..8]", () => {
    const d = (n: string) => [...createHash("sha256").update(`global:${n}`).digest().subarray(0, 8)];
    expect([...KDISC.refreshReserve]).toEqual(d("refresh_reserve"));
    expect([...KDISC.refreshObligation]).toEqual(d("refresh_obligation"));
    expect([...KDISC.repayV2]).toEqual(d("repay_obligation_liquidity_v2"));
    expect([...KDISC.depositV2]).toEqual(d("deposit_reserve_liquidity_and_obligation_collateral_v2"));
  });

  it("reserve offsets give the accounts Kamino's own deposit transactions name (observed on mainnet 2026-12-09)", () => {
    // SOL reserve: liquidity supply, cToken mint, cToken supply, collateral farm, Scope feed.
    expect(R.SOL).toMatchObject({
      market: KAMINO_MAIN_MARKET, mint: WSOL_MINT, decimals: 9, tokenProgram: TOKEN_PROGRAM_ID,
      supplyVault: "GafNuUXj9rxGLn4y79dPu6MHSuPWeJR6UtTWuexpGh3U", collateralMint: "2UywZrUdyqs5vDchy7fKQJKau2RVyuzBev2XKGPDSiX1",
      collateralSupplyVault: "8NXMyRD91p3nof61BTkJvrfpGTASHygz1cUvc3HvwyGS", farmCollateral: "955xWFhSDcDiUgUr4sBRtCpTLiMd4H5uZLAmgtP3R3sX",
      scope: "3t4JZcueEzTbVP6kLxXrL3VpWx45jDer4eqysweBchNH", pyth: null, switchboardPrice: null, switchboardTwap: null, status: 0,
    });
    expect(R.JitoSOL).toMatchObject({
      supplyVault: "6sga1yRArgQRqa8Darhm54EBromEpV3z8iDAvMTVYXB3", collateralMint: "9ucQp7thL38MDDTSER5ou24QnVSTZFLevDsZC1cAFkKy",
      collateralSupplyVault: "7y5Nko765HcZiTd2gFtxorELuJZcbQqmrmTbUVoiwGyS", farmCollateral: null, farmDebt: null,
    });
    expect(R.PYUSD.tokenProgram).toBe(TOKEN_2022_PROGRAM_ID);
    expect(R.PYUSD.farmDebt).not.toBeNull();
    expect(marketAuthority(KAMINO_MAIN_MARKET)).toBe("9DrvZvyWh1HuAoZxvYWMvkf2XCzryCpGgHqrMjyDWpmo");
  });

  it("obligation offsets: slots in order, elevation group, referrer, refresh_obligation values", () => {
    const o = ob1();
    expect(o.owner).toBe(OWNER);
    expect(o.deposits.map((d) => d.reserve)).toEqual([R.JitoSOL.address, R.SOL.address]);
    expect(o.borrows.map((b) => b.reserve)).toEqual([R.USDC.address, R.PYUSD.address]);
    expect(o.referrer).toBeNull();
    const b = obligationBytes({ deposits: [], borrows: [] });
    const dv = new DataView(b.buffer);
    const put = (at: number, usd: number) => {
      const v = BigInt(usd) << 60n;
      dv.setBigUint64(at, v & ((1n << 64n) - 1n), true);
      dv.setBigUint64(at + 8, v >> 64n, true);
    };
    put(OBLIGATION_AT.unhealthyBorrowValueSf, 800);
    put(OBLIGATION_AT.bfAdjustedDebtSf, 600);
    expect(obligationValues(b).buffer).toBeCloseTo(0.25, 12);
  });
});

describe("builder: the instruction sequence Kamino's app sends", () => {
  it("repay part of a USDC debt: CU, refresh every reserve (the repaid one last), refresh_obligation, repay v2, refresh again", () => {
    const o = ob1();
    const { tx, postRefresh, source } = buildKaminoActionTx({ kind: "repay", owner: OWNER, obligation: o, reserves, reserve: R.USDC, amount: 100_000_000n, recentBlockhash: BH });
    const m = parseTransaction(tx.serialize()).message;
    expect(postRefresh).toBe(true);
    expect(names(m)).toEqual(["cuLimit", "cuPrice", "refreshReserve", "refreshReserve", "refreshReserve", "refreshReserve", "refreshObligation", "repay", "refreshReserve", "refreshReserve", "refreshReserve", "refreshReserve", "refreshObligation"]);
    expect(refreshOrder(o, R.USDC.address)).toEqual([R.JitoSOL.address, R.SOL.address, R.PYUSD.address, R.USDC.address]);
    const ix = m.instructions[7];
    expect(ix.accounts.map((a) => a.pubkey)).toEqual([
      OWNER, OBLIGATION, KAMINO_MAIN_MARKET, R.USDC.address, R.USDC.mint, R.USDC.supplyVault, source, TOKEN_PROGRAM_ID, SYSVAR_INSTRUCTIONS_ID,
      KLEND_PROGRAM_ID, KLEND_PROGRAM_ID, marketAuthority(KAMINO_MAIN_MARKET), FARMS_PROGRAM_ID,
    ]);
    expect(ix.accounts.length).toBe(REPAY_V2_ACCOUNTS);
    expect(source).toBe(ataFor(R.USDC.mint, OWNER));
    expect(new DataView(ix.data.buffer, ix.data.byteOffset).getBigUint64(8, true)).toBe(100_000_000n);
    // refresh_obligation: market, obligation, deposits then borrows in slot order.
    expect(m.instructions[6].accounts.map((a) => a.pubkey)).toEqual([KAMINO_MAIN_MARKET, OBLIGATION, R.JitoSOL.address, R.SOL.address, R.USDC.address, R.PYUSD.address]);
    // refresh_reserve: reserve, market, three unset oracles = program id, Scope feed.
    expect(m.instructions[5].accounts.map((a) => a.pubkey)).toEqual([R.USDC.address, KAMINO_MAIN_MARKET, KLEND_PROGRAM_ID, KLEND_PROGRAM_ID, KLEND_PROGRAM_ID, R.USDC.scope]);
    expect(() => assertKaminoIntent(tx.serialize(), { wallet: OWNER, kind: "repay", obligation: o, reserves, reserve: R.USDC.address, amount: 100_000_000n })).not.toThrow();
  });

  it("repay a Token-2022 debt with a debt farm: token program and farm accounts from the reserve", () => {
    const o = ob1();
    const { tx, source } = buildKaminoActionTx({ kind: "repay", owner: OWNER, obligation: o, reserves, reserve: R.PYUSD, amount: 5_000_000n, recentBlockhash: BH });
    const m = parseTransaction(tx.serialize()).message;
    const ix = m.instructions.find((x) => x.data.length === 16)!;
    expect(source).toBe(ataFor(R.PYUSD.mint, OWNER, TOKEN_2022_PROGRAM_ID));
    expect(ix.accounts[7].pubkey).toBe(TOKEN_2022_PROGRAM_ID);
    expect(ix.accounts[9].pubkey).toBe(obligationFarmState(R.PYUSD.farmDebt!, OBLIGATION));
    expect(ix.accounts[10].pubkey).toBe(R.PYUSD.farmDebt);
    expect(ix.accounts[9].isWritable && ix.accounts[10].isWritable).toBe(true);
    expect(() => assertKaminoIntent(tx.serialize(), { wallet: OWNER, kind: "repay", obligation: o, reserves, reserve: R.PYUSD.address, amount: 5_000_000n })).not.toThrow();
  });

  it("repay ALL of a SOL debt: u64::MAX, wrap > debt, second refresh without the repaid reserve, wSOL closed back", () => {
    const o = parseObligationRefs(OBLIGATION, obligationBytes({ deposits: [[R.JitoSOL.address, 10_000_000_000n]], borrows: [[R.SOL.address, 3_000_000_000n]], group: 2 }));
    const wrap = 3_010_000_000n;
    const { tx } = buildKaminoActionTx({ kind: "repay", owner: OWNER, obligation: o, reserves, reserve: R.SOL, amount: U64_MAX, wrapLamports: wrap, recentBlockhash: BH });
    const m = parseTransaction(tx.serialize()).message;
    expect(names(m)).toEqual(["cuLimit", "cuPrice", "ataCreateIdempotent", "systemTransfer", "syncNative", "refreshReserve", "refreshReserve", "refreshObligation", "repay", "refreshReserve", "refreshReserve", "refreshObligation", "closeAccount"]);
    const s = checkKaminoStructure(m);
    expect(s.amount).toBe(U64_MAX);
    expect(s.wrap).toEqual({ lamports: wrap });
    // Elevation group: the deposit reserves follow the repay accounts, writable.
    expect(s.actionIx.accounts.length).toBe(REPAY_V2_ACCOUNTS + 1);
    expect(s.actionIx.accounts[13]).toMatchObject({ pubkey: R.JitoSOL.address, isWritable: true });
    expect(m.instructions[11].accounts.map((a) => a.pubkey)).toEqual([KAMINO_MAIN_MARKET, OBLIGATION, R.JitoSOL.address]);
    expect(() => assertKaminoIntent(tx.serialize(), { wallet: OWNER, kind: "repay", obligation: o, reserves, reserve: R.SOL.address, amount: U64_MAX, wrapLamports: wrap })).not.toThrow();
  });

  it("deposit SOL collateral (collateral farm): 17 accounts in IDL order", () => {
    const o = ob1();
    const { tx, source } = buildKaminoActionTx({ kind: "deposit", owner: OWNER, obligation: o, reserves, reserve: R.SOL, amount: 250_000_000n, recentBlockhash: BH });
    const m = parseTransaction(tx.serialize()).message;
    const s = checkKaminoStructure(m);
    expect(s.action).toBe("deposit");
    expect(s.actionIx.accounts.map((a) => a.pubkey)).toEqual([
      OWNER, OBLIGATION, KAMINO_MAIN_MARKET, marketAuthority(KAMINO_MAIN_MARKET), R.SOL.address, WSOL_MINT, R.SOL.supplyVault, R.SOL.collateralMint, R.SOL.collateralSupplyVault,
      source, KLEND_PROGRAM_ID, TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID, SYSVAR_INSTRUCTIONS_ID, obligationFarmState(R.SOL.farmCollateral!, OBLIGATION), R.SOL.farmCollateral, FARMS_PROGRAM_ID,
    ]);
    expect(s.actionIx.accounts.length).toBe(DEPOSIT_V2_ACCOUNTS);
    expect(() => assertKaminoIntent(tx.serialize(), { wallet: OWNER, kind: "deposit", obligation: o, reserves, reserve: R.SOL.address, amount: 250_000_000n, wrapLamports: 250_000_000n })).not.toThrow();
  });

  it("refuses amounts of 0, repaying a reserve with no debt and depositing into a reserve with no deposit", () => {
    const o = ob1();
    const base = { owner: OWNER, obligation: o, reserves, recentBlockhash: BH };
    expect(() => buildKaminoActionTx({ ...base, kind: "repay", reserve: R.USDC, amount: 0n })).toThrow();
    expect(() => buildKaminoActionTx({ ...base, kind: "repay", reserve: R.JitoSOL, amount: 1n })).toThrow(/no debt/);
    expect(() => buildKaminoActionTx({ ...base, kind: "deposit", reserve: R.USDC, amount: 1n })).toThrow(/no deposit/);
  });
});

describe("guard and /api/rpc refuse anything else", () => {
  const o = ob1();
  const intent: KaminoIntent = { wallet: OWNER, kind: "repay", obligation: o, reserves, reserve: R.USDC.address, amount: 100_000_000n };
  const good = () => buildKaminoActionTx({ kind: "repay", owner: OWNER, obligation: o, reserves, reserve: R.USDC, amount: 100_000_000n, recentBlockhash: BH }).tx;
  const recompile = (tx: VersionedTransaction, edit: (ixs: ReturnType<typeof decompile>) => ReturnType<typeof decompile>, payer = OWNER) => {
    const ixs = edit(decompile(tx));
    return new VersionedTransaction(new TransactionMessage({ payerKey: new PublicKey(payer), recentBlockhash: BH, instructions: ixs }).compileToV0Message());
  };
  const decompile = (tx: VersionedTransaction) => TransactionMessage.decompile(tx.message).instructions;

  it("the untouched transaction passes the guard and /api/rpc simulate / send", () => {
    expect(() => assertKaminoIntent(good().serialize(), intent)).not.toThrow();
    const sim = { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", accounts: { encoding: "base64", addresses: [OBLIGATION] } };
    expect(validate(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "simulateTransaction", params: [b64(good().serialize()), sim] })).ok).toBe(true);
  });

  it("a different amount, another obligation's owner, or another wallet is refused", () => {
    expect(() => assertKaminoIntent(good().serialize(), { ...intent, amount: 99n })).toThrow(/amount/);
    expect(() => assertKaminoIntent(good().serialize(), { ...intent, wallet: OTHER })).toThrow(/owner/);
    expect(() => assertKaminoIntent(good().serialize(), { ...intent, kind: "deposit" })).toThrow();
    expect(() => assertKaminoIntent(good().serialize(), { ...intent, reserve: R.PYUSD.address })).toThrow(/reserve/);
  });

  it("an extra transfer to someone else is refused by the guard and by /api/rpc", () => {
    const evil = recompile(good(), (ixs) => [...ixs, SystemProgram.transfer({ fromPubkey: new PublicKey(OWNER), toPubkey: new PublicKey(OTHER), lamports: 1n })]);
    expect(() => assertKaminoIntent(evil.serialize(), intent)).toThrow(/sequence|System/);
    const r = validate(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "simulateTransaction", params: [b64(evil.serialize()), { encoding: "base64", sigVerify: false }] }));
    expect(r.ok).toBe(false);
  });

  it("tokens from another account, an unexpected writable account or an unknown program are refused", () => {
    const swapSource = recompile(good(), (ixs) => {
      ixs[7].keys[6] = { ...ixs[7].keys[6], pubkey: new PublicKey(ataFor(R.USDC.mint, OTHER)) };
      return ixs;
    });
    expect(() => assertKaminoIntent(swapSource.serialize(), intent)).toThrow(/your own token account/);
    const writable = recompile(good(), (ixs) => {
      ixs[2].keys[1] = { ...ixs[2].keys[1], isWritable: true }; // the market, writable
      return ixs;
    });
    expect(() => assertKaminoIntent(writable.serialize(), intent)).toThrow(/writable/);
    const foreign = recompile(good(), (ixs) => [ixs[0], ixs[1], { ...ixs[2], programId: new PublicKey(FARMS_PROGRAM_ID) }, ...ixs.slice(3)]);
    expect(() => checkKaminoStructure(parseTransaction(foreign.serialize()).message)).toThrow(/program not allowed/);
  });

  it("a compute-unit limit or price above the caps is refused", () => {
    const big = recompile(good(), (ixs) => [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...ixs.slice(1)]);
    expect(() => checkKaminoStructure(parseTransaction(big.serialize()).message)).toThrow(/compute unit limit/);
    const pricey = recompile(good(), (ixs) => [ixs[0], ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000_000 }), ...ixs.slice(2)]);
    expect(() => checkKaminoStructure(parseTransaction(pricey.serialize()).message)).toThrow(/compute unit price/);
  });

  it("a missing reserve refresh or a reordered refresh_obligation is refused", () => {
    const missing = recompile(good(), (ixs) => [...ixs.slice(0, 2), ...ixs.slice(3)]);
    expect(() => assertKaminoIntent(missing.serialize(), intent)).toThrow();
    const reordered = recompile(good(), (ixs) => {
      const k = ixs[6].keys;
      [k[2], k[3]] = [k[3], k[2]];
      return ixs;
    });
    expect(() => assertKaminoIntent(reordered.serialize(), intent)).toThrow(/refresh_obligation/);
  });

  it("signed bytes: identical message passes, a wallet-modified one is refused", () => {
    const tx = good();
    const msg = tx.message.serialize();
    const fakeSig = new Uint8Array(64).fill(7);
    const signed = new Uint8Array([1, ...fakeSig, ...msg]);
    expect(verifySignedBytes(signed, msg, (b) => assertKaminoIntent(b, intent)).signature.length).toBeGreaterThan(40);
    const other = recompile(tx, (ixs) => [ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 }), ...ixs.slice(1)]).message.serialize();
    expect(() => verifySignedBytes(new Uint8Array([1, ...fakeSig, ...other]), msg, (b) => assertKaminoIntent(b, intent))).toThrow(/different transaction/);
  });
});

describe("target-buffer math (same rule as the Borrow positions row)", () => {
  // JitoSOL 10 @ $200, LT 0.8; USDC debt 1200, BF 1. C = 1600, D = 1200, buffer = 25%.
  const s: KState = {
    collateral: [{ reserve: "J", mint: "Jm", symbol: "JitoSOL", decimals: 9, price: 200, weight: 0.8, amount: 10, sol: true }],
    debt: [{ reserve: "U", mint: "Um", symbol: "USDC", decimals: 6, price: 1, weight: 1, amount: 1200, sol: false }],
    solPrice: 180,
  };
  it("buffer, SOL liquidation price and distance", () => {
    const m = metrics(s);
    expect(m.buffer).toBeCloseTo(0.25, 12);
    // Liquidated when 10 × 200k × 0.8 = 1200 -> k = 0.75: SOL at 135.
    expect(m.liqPrice).toBeCloseTo(135, 9);
    expect(m.distance).toBeCloseTo(0.25, 12);
  });
  it("repay / deposit for a target buffer land exactly on it", () => {
    for (const t of [0.3, 0.4, 0.5]) {
      const r = repayForBuffer(s, "U", t);
      expect(metrics(afterRepay(s, "U", r.tokens)).buffer).toBeCloseTo(t, 10);
      const d = depositForBuffer(s, "J", t);
      expect(metrics(afterDeposit(s, "J", d.tokens)).buffer).toBeCloseTo(t, 10);
    }
    expect(repayForBuffer(s, "U", 0.4).tokens).toBeCloseTo(240, 9); // D' = 0.6 × 1600 = 960
    expect(depositForBuffer(s, "J", 0.4).tokens).toBeCloseTo(2.5, 9); // C' = 1200 / 0.6 = 2000 -> +400 / 160
  });
  it("already above the target needs nothing; a target out of reach repays the whole leg and says so", () => {
    expect(repayForBuffer(s, "U", 0.1)).toEqual({ tokens: 0, usd: 0 });
    const two: KState = { ...s, debt: [...s.debt, { reserve: "S", mint: "Sm", symbol: "SOL", decimals: 9, price: 180, weight: 1, amount: 2, sol: true }] };
    const r = repayForBuffer(two, "S", 0.6);
    expect(r.tokens).toBe(2);
    expect(r.short).toBe(true);
  });
  it("repaying moves the SOL liquidation price away; base units round up", () => {
    expect(metrics(afterRepay(s, "U", 240)).liqPrice!).toBeLessThan(135);
    expect(toBaseUnitsCeil(1.5, 6)).toBe(1_500_001n);
    expect(toBaseUnitsCeil(0, 6)).toBe(0n);
  });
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

// The action instruction helper is exported for the guard tests above; keep it referenced.
void actionIx;

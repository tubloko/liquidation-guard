// Reduce part of a Jupiter Perps position (docs/jupiter-partial-close.md): instruction layout (byte parity with mainnet
// createDecreasePositionMarketRequest data), builder + structural allow-list + guard (tamper cases), the /api/rpc
// relay check, the signed-bytes check, the settlement math and the post-sign tracking of a reduce.
// Wallets are synthetic (test/synthetic.ts); custodies are the real accounts from the Jupiter fixtures.
import { describe, expect, it } from "vitest";
import { ComputeBudgetProgram, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { syntheticKey, syntheticKeypair } from "./synthetic";
import { jupiterFixtures } from "./helpers";
import { b64ToBytes } from "../lib/jupiter/bytes";
import { CUSTODIES, JLP_POOL } from "../lib/jupiter/constants";
import { decodeCustody, type PositionCore } from "../lib/jupiter/layout";
import { positionPda } from "../lib/jupiter/pdas";
import { decodeCreateDecreasePositionMarketRequest, encodeCreateDecreasePositionMarketRequest } from "../lib/tx/encode";
import { ataAddress, perpetualsPda, type PositionRef } from "../lib/tx/build";
import { buildDecreaseRequestIx, buildReduceTx, decreaseRequestPda, reduceSlippageBound } from "../lib/tx/reduceBuild";
import { checkReduceStructure, isReduceMessage } from "../lib/tx/reduceStructural";
import { assertReduceIntent, type ReduceIntent } from "../lib/tx/reduceGuard";
import { sizeForFraction, verifySignedReduce } from "../lib/tx/reduceFlow";
import { SignedTxMismatch } from "../lib/tx/signed";
import { parseTransaction } from "../lib/tx/wire";
import { checkTxParams } from "../lib/rpc/proxy";
import { PERPS_PROGRAM_ID, REDUCE_SLIPPAGE_MAX, USDC_MINT, WSOL_MINT } from "../lib/tx/constants";
import { closeAllAfter, closeFeeUsd, distanceToLiq, fractionForDistance, liquidationPrice, previewCloseAll, previewReduce, reduceAfter, usdcAfterSwap } from "../lib/risk-core/jupiterMath";
import { borrowFeeUsd, projectedCumulativeInterest } from "../lib/risk-core/jupiterCarry";
import { classify, initialFacts, withAccountRead, type Facts } from "../lib/tx/status";
import { blockingRequest, clearPending, loadPending, pendingKey, savePending, type KV, type PendingRequest } from "../lib/tx/pending";
import { pollOnce, trackOf, type ChainReader } from "../lib/tx/flow";

const hex = (h: string) => new Uint8Array(h.match(/../g)!.map((x) => parseInt(x, 16)));
const toHex = (b: Uint8Array) => Buffer.from(b).toString("hex");

// ---- instruction data: four mainnet shapes (params only, no accounts) --------------------------------------------
const MAINNET_DATA = [
  // collateral withdrawal only (size 0), no bound (long: priceSlippage 0)
  "4ac6c356c163014f60a1980100000000000000000000000000000000000000000000bb6e1a6b00000000",
  // close the entire position: entirePosition Some(true)
  "4ac6c356c163014f000000000000000000000000000000008b6659040b00000000010176e9275fa2010000",
  // partial size decrease with proportional collateral, entirePosition Some(false)
  "4ac6c356c163014fae86520100000000d2576398000000006459745800000000000100ed235f75e3923627",
  // built by Jupiter's perps-api POST /v1/positions/decrease (25 % of a SOL long)
  "4ac6c356c163014f2d25ae3b000000003be0c60a04000000855e7a0300000000000100ffba618e36998844",
  // perps-api, whole position (SOL long, paid in SOL): size 0, collateral 0, entirePosition Some(true)
  "4ac6c356c163014f0000000000000000000000000000000083aa7a0300000000000101578917ae46a7620e",
  // perps-api, whole position (SOL short, USDC)
  "4ac6c356c163014f00000000000000000000000000000000d6069f030000000000010102ed1a8938f129a8",
  // perps-api, 25 % of a SOL long paid in USDC: no jupiterMinimumOut (the keeper's pool swap)
  "4ac6c356c163014f5047d79300000000b3fa3cdc04000000fe5d7a03000000000001001460f4fa40b130e0",
];

describe("createDecreasePositionMarketRequest layout", () => {
  it("decodes and re-encodes mainnet instruction data byte for byte", () => {
    for (const h of MAINNET_DATA) {
      const p = decodeCreateDecreasePositionMarketRequest(hex(h));
      expect(toHex(encodeCreateDecreasePositionMarketRequest(p))).toBe(h);
    }
    const partial = decodeCreateDecreasePositionMarketRequest(hex(MAINNET_DATA[2]));
    expect(partial.entirePosition).toBe(false);
    expect(partial.sizeUsdDelta).toBeGreaterThan(0n);
    expect(partial.jupiterMinimumOut).toBeNull();
    expect(decodeCreateDecreasePositionMarketRequest(hex(MAINNET_DATA[1])).entirePosition).toBe(true);
  });
  it("our request is 42 bytes: collateral 0, size, bound, None, None, counter", () => {
    const d = encodeCreateDecreasePositionMarketRequest({ collateralUsdDelta: 0n, sizeUsdDelta: 250_000_000n, priceSlippage: 58_000_000n, jupiterMinimumOut: null, entirePosition: null, counter: 7n });
    expect(d.length).toBe(42);
    expect(toHex(d)).toBe("4ac6c356c163014f" + "0000000000000000" + "80b2e60e00000000" + "8002750300000000" + "00" + "00" + "0700000000000000");
  });
  it("rejects a wrong discriminator, bad option tags and trailing bytes", () => {
    const good = hex(MAINNET_DATA[0]);
    const wrongDisc = good.slice();
    wrongDisc[0] ^= 1;
    expect(() => decodeCreateDecreasePositionMarketRequest(wrongDisc)).toThrow(/discriminator/);
    const badTag = good.slice();
    badTag[32] = 2;
    expect(() => decodeCreateDecreasePositionMarketRequest(badTag)).toThrow(/option tag/);
    expect(() => decodeCreateDecreasePositionMarketRequest(Uint8Array.from([...good, 0]))).toThrow(/trailing/);
  });
});

// ---- builder, structure, guard ------------------------------------------------------------------------------------
const OWNER = syntheticKey("reduce/owner-1");
const OTHER = syntheticKey("reduce/other-1");
function ref(side: "long" | "short", market: "SOL" | "BTC" = "SOL", collateral: "SOL" | "BTC" | "USDC" = side === "long" ? market : "USDC"): PositionRef {
  return { owner: OWNER, pool: JLP_POOL, address: positionPda(OWNER, CUSTODIES[market], CUSTODIES[collateral], side), custody: CUSTODIES[market], collateralCustody: CUSTODIES[collateral], side };
}
const BH = "11111111111111111111111111111111";
const SIZE = 1_000_000_000n; // $1,000
const MARK = 60;

function intentFor(position: PositionRef, desiredMint: string, sizeUsdDelta: bigint): ReduceIntent {
  const lo = reduceSlippageBound(position.side, MARK, position.side === "long" ? REDUCE_SLIPPAGE_MAX : 0);
  const hi = reduceSlippageBound(position.side, MARK, position.side === "long" ? 0 : REDUCE_SLIPPAGE_MAX);
  return { wallet: OWNER, position, desiredMint, entire: false, sizeUsdDelta, sizeUsdBefore: SIZE, slippage: { min: lo < hi ? lo : hi, max: lo < hi ? hi : lo } };
}
function build(position: PositionRef, desiredMint: string, o: Partial<{ size: bigint; counter: bigint; slip: number; entire: boolean }> = {}) {
  return buildReduceTx({ position, desiredMint, entire: o.entire, sizeUsdDelta: o.size ?? SIZE / 4n, priceSlippage: reduceSlippageBound(position.side, MARK, o.slip ?? 0.01), counter: o.counter ?? 42n, recentBlockhash: BH });
}
/** Rebuilds a message from instructions (tamper helper). */
function txOf(ixs: TransactionInstruction[], payer = OWNER) {
  return new VersionedTransaction(new TransactionMessage({ payerKey: new PublicKey(payer), recentBlockhash: BH, instructions: ixs }).compileToV0Message());
}
function ixsOf(tx: VersionedTransaction): TransactionInstruction[] {
  return TransactionMessage.decompile(tx.message).instructions;
}

describe("reduce builder", () => {
  it("USDC short: CU limit, CU price, owner's USDC account (idempotent), the decrease request with IDL accounts", () => {
    const p = ref("short");
    const b = build(p, USDC_MINT);
    const m = parseTransaction(b.tx.serialize()).message;
    expect(m.instructions.map((i) => i.programId.slice(0, 6))).toEqual(["Comput", "Comput", "AToken", "PERPHj"]);
    const ix = m.instructions[3];
    const request = decreaseRequestPda(p.address, 42n);
    expect(ix.accounts.map((a) => a.pubkey)).toEqual([
      OWNER, ataAddress(USDC_MINT, OWNER), perpetualsPda(), JLP_POOL, p.address, request, ataAddress(USDC_MINT, request), p.custody, p.collateralCustody, USDC_MINT,
      PERPS_PROGRAM_ID, "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", "11111111111111111111111111111111", "37hJBDnntwqhGbK7L6M1bLyvccj4u55CCUiLPdYkiqBN", PERPS_PROGRAM_ID,
    ]);
    // only owner, receiving account, request and request ATA are writable; the position is not
    expect(ix.accounts.filter((a) => a.isWritable).map((a) => a.pubkey)).toEqual([OWNER, ataAddress(USDC_MINT, OWNER), request, ataAddress(USDC_MINT, request)]);
    expect(b.positionRequest).toBe(request);
    expect(isReduceMessage(m)).toBe(true);
  });
  it("request PDA uses the Decrease seed [2] (an increase uses [1])", () => {
    const p = ref("long");
    const c = new Uint8Array(8);
    new DataView(c.buffer).setBigUint64(0, 9n, true);
    const want = PublicKey.findProgramAddressSync([new TextEncoder().encode("position_request"), new PublicKey(p.address).toBytes(), c, Uint8Array.from([2])], new PublicKey(PERPS_PROGRAM_ID))[0].toBase58();
    expect(decreaseRequestPda(p.address, 9n)).toBe(want);
  });
  it("SOL long: no token account is created (SOL is paid out as SOL)", () => {
    const m = parseTransaction(build(ref("long"), WSOL_MINT).tx.serialize()).message;
    expect(m.instructions.map((i) => i.programId.slice(0, 6))).toEqual(["Comput", "Comput", "PERPHj"]);
  });
  it("price bound: long = min price below the mark, short = max price above it", () => {
    expect(reduceSlippageBound("long", 100, 0.01)).toBe(99_000_000n);
    expect(reduceSlippageBound("short", 100, 0.01)).toBe(101_000_000n);
  });
  it("sizeForFraction floors and refuses 0 or more than 90 %", () => {
    expect(sizeForFraction(1_000_000_001n, 0.25)).toBe(250_000_000n);
    expect(() => sizeForFraction(SIZE, 0)).toThrow();
    expect(() => sizeForFraction(SIZE, 0.95)).toThrow();
    expect(() => sizeForFraction(SIZE, 1)).toThrow();
  });
});

describe("reduce guard: accepts the app's transaction, rejects tampering", () => {
  const p = ref("short");
  const intent = intentFor(p, USDC_MINT, SIZE / 4n);
  const good = build(p, USDC_MINT);
  const reject = (tx: VersionedTransaction, re: RegExp, it2: ReduceIntent = intent) => expect(() => assertReduceIntent(tx.serialize(), it2)).toThrow(re);

  it("accepts the built transaction (token and SOL paths)", () => {
    const g = assertReduceIntent(good.tx.serialize(), intent);
    expect(g.params.sizeUsdDelta).toBe(SIZE / 4n);
    expect(g.receivingAccount).toBe(ataAddress(USDC_MINT, OWNER));
    const lp = ref("long");
    expect(() => assertReduceIntent(build(lp, WSOL_MINT).tx.serialize(), intentFor(lp, WSOL_MINT, SIZE / 4n))).not.toThrow();
  });
  it("size differs from what was chosen, or reaches the whole position", () => {
    reject(build(p, USDC_MINT, { size: SIZE / 2n }).tx, /size to close does not match/);
    reject(build(p, USDC_MINT, { size: SIZE }).tx, /smaller than the position/, intentFor(p, USDC_MINT, SIZE));
  });
  it("collateral withdrawal, swap leg or entire-position flag in the data", () => {
    for (const [patch, re] of [
      [{ collateralUsdDelta: 1n }, /collateralUsdDelta must be 0/],
      [{ jupiterMinimumOut: 5n }, /jupiterMinimumOut must be None/],
      [{ entirePosition: true }, /whole-position close carries sizeUsdDelta 0/],
      [{ entirePosition: true, sizeUsdDelta: 0n }, /you chose to close a part/],
      [{ entirePosition: false }, /entirePosition must be None or true/],
    ] as const) {
      const ixs = ixsOf(good.tx);
      const d = decodeCreateDecreasePositionMarketRequest(ixs[3].data);
      ixs[3] = new TransactionInstruction({ programId: ixs[3].programId, keys: ixs[3].keys, data: Buffer.from(encodeCreateDecreasePositionMarketRequest({ ...d, ...patch })) });
      reject(txOf(ixs), re);
    }
  });
  it("price bound with no protection or outside the band", () => {
    const ixs = ixsOf(good.tx);
    const d = decodeCreateDecreasePositionMarketRequest(ixs[3].data);
    for (const ps of [0n, (1n << 64n) - 1n, reduceSlippageBound("short", MARK, 0.1), reduceSlippageBound("short", MARK, -0.01)]) {
      ixs[3] = new TransactionInstruction({ programId: ixs[3].programId, keys: ixs[3].keys, data: Buffer.from(encodeCreateDecreasePositionMarketRequest({ ...d, priceSlippage: ps })) });
      reject(txOf(ixs), /price bound outside/);
    }
  });
  it("an extra instruction (SOL transfer, second ATA) or a reordered sequence", () => {
    const ixs = ixsOf(good.tx);
    reject(txOf([...ixs, SystemProgram.transfer({ fromPubkey: new PublicKey(OWNER), toPubkey: new PublicKey(OTHER), lamports: 1 })]), /program not allowed|unexpected instruction sequence/);
    reject(txOf([ixs[0], ixs[1], ixs[2], ixs[2], ixs[3]]), /unexpected instruction sequence/);
    reject(txOf([ixs[1], ixs[0], ixs[2], ixs[3]]), /unexpected instruction sequence/);
    reject(txOf([ixs[0], ixs[1], ixs[3]]), /must be present for tokens/); // USDC without the ATA instruction
    const lp = ref("long");
    const sol = ixsOf(build(lp, WSOL_MINT).tx);
    const withAta = [sol[0], sol[1], ixs[2], sol[2]];
    expect(() => assertReduceIntent(txOf(withAta).serialize(), intentFor(lp, WSOL_MINT, SIZE / 4n))).toThrow(/absent for SOL|receiving account/);
  });
  it("token account creation for someone else", () => {
    const ixs = ixsOf(good.tx);
    const k = ixs[2].keys.map((x) => ({ ...x }));
    k[1] = { ...k[1], pubkey: new PublicKey(ataAddress(USDC_MINT, OTHER)) };
    k[2] = { pubkey: new PublicKey(OTHER), isSigner: false, isWritable: false };
    ixs[2] = new TransactionInstruction({ programId: ixs[2].programId, keys: k, data: ixs[2].data });
    reject(txOf(ixs), /owner's own receiving account/);
  });
  it("swapped accounts: receiving account, request PDA, desired mint, position", () => {
    const swap = (i: number, to: string, re: RegExp) => {
      const ixs = ixsOf(good.tx);
      const k = ixs[3].keys.map((x) => ({ ...x }));
      k[i] = { ...k[i], pubkey: new PublicKey(to) };
      ixs[3] = new TransactionInstruction({ programId: ixs[3].programId, keys: k, data: ixs[3].data });
      reject(txOf(ixs), re);
    };
    swap(1, ataAddress(USDC_MINT, OTHER), /receiving|receivingAccount/);
    swap(5, decreaseRequestPda(p.address, 43n), /positionRequest/);
    swap(9, CUSTODIES.USDT, /payout token|desiredMint|receiving account/);
    swap(4, positionPda(OTHER, CUSTODIES.SOL, CUSTODIES.USDC, "short"), /position/);
  });
  it("the position marked writable, a second signer, a lookup table, another fee payer", () => {
    const ixs = ixsOf(good.tx);
    const k = ixs[3].keys.map((x) => ({ ...x }));
    k[4] = { ...k[4], isWritable: true };
    reject(txOf([ixs[0], ixs[1], ixs[2], new TransactionInstruction({ programId: ixs[3].programId, keys: k, data: ixs[3].data })]), /position\) must not be writable|unexpected writable/);
    const k2 = ixs[3].keys.map((x) => ({ ...x }));
    k2[13] = { pubkey: new PublicKey(OTHER), isSigner: true, isWritable: false };
    reject(txOf([ixs[0], ixs[1], ixs[2], new TransactionInstruction({ programId: ixs[3].programId, keys: k2, data: ixs[3].data })]), /signer/);
    reject(txOf(ixs, OTHER), /fee payer|signer/);
    const alt = new VersionedTransaction(new TransactionMessage({ payerKey: new PublicKey(OWNER), recentBlockhash: BH, instructions: ixs }).compileToV0Message([
      { key: new PublicKey(OTHER), state: { deactivationSlot: BigInt("18446744073709551615"), lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, authority: undefined, addresses: [new PublicKey(JLP_POOL)] }, isActive: () => true } as any,
    ]));
    reject(alt, /lookup tables/);
  });
  it("a fee bomb (compute unit price above the cap)", () => {
    const ixs = ixsOf(good.tx);
    reject(txOf([ixs[0], ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 5_000_000 }), ixs[2], ixs[3]]), /compute unit price/);
  });
  it("the add-collateral structural check does not accept a reduce, and vice versa", async () => {
    const { checkStructure } = await import("../lib/tx/structural");
    expect(() => checkStructure(parseTransaction(good.tx.serialize()).message)).toThrow();
    const { buildAddCollateralTx } = await import("../lib/tx/build");
    const add = buildAddCollateralTx({ position: p, inputMint: USDC_MINT, amount: 5_000_000n, priceSlippage: 66_000_000n, counter: 1n, recentBlockhash: BH }).tx;
    expect(() => checkReduceStructure(parseTransaction(add.serialize()).message)).toThrow();
  });
});

describe("/api/rpc relays the reduce transaction in its narrowest form", () => {
  const p = ref("short");
  const tx = build(p, USDC_MINT).tx;
  const b64 = Buffer.from(tx.serialize()).toString("base64");
  it("simulate: allowed; send: only when signed", () => {
    expect(checkTxParams("simulateTransaction", [b64, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true }])).toBeNull();
    expect(checkTxParams("sendTransaction", [b64, { encoding: "base64" }])).toMatch(/not signed/);
    tx.sign([syntheticKeypair("reduce/owner-1")]);
    expect(checkTxParams("sendTransaction", [Buffer.from(tx.serialize()).toString("base64"), { encoding: "base64", skipPreflight: false }])).toBeNull();
  });
  it("refuses a reduce carrying a collateral withdrawal or an extra transfer", () => {
    const ixs = ixsOf(build(p, USDC_MINT).tx);
    const d = decodeCreateDecreasePositionMarketRequest(ixs[3].data);
    const bad = txOf([ixs[0], ixs[1], ixs[2], new TransactionInstruction({ programId: ixs[3].programId, keys: ixs[3].keys, data: Buffer.from(encodeCreateDecreasePositionMarketRequest({ ...d, collateralUsdDelta: 10n })) })]);
    expect(checkTxParams("simulateTransaction", [Buffer.from(bad.serialize()).toString("base64"), { encoding: "base64", sigVerify: false }])).toMatch(/collateralUsdDelta/);
    const extra = txOf([...ixs, SystemProgram.transfer({ fromPubkey: new PublicKey(OWNER), toPubkey: new PublicKey(OTHER), lamports: 1 })]);
    expect(checkTxParams("simulateTransaction", [Buffer.from(extra.serialize()).toString("base64"), { encoding: "base64", sigVerify: false }])).not.toBeNull();
  });
});

describe("signed bytes of a reduce", () => {
  const p = ref("short");
  const intent = intentFor(p, USDC_MINT, SIZE / 4n);
  it("accepts the guarded message signed by the owner", () => {
    const b = build(p, USDC_MINT);
    const msg = b.tx.message.serialize();
    b.tx.sign([syntheticKeypair("reduce/owner-1")]);
    const v = verifySignedReduce(b.tx.serialize(), msg, intent);
    expect(v.signature.length).toBeGreaterThan(40);
    expect(v.guard.params.sizeUsdDelta).toBe(SIZE / 4n);
  });
  it("refuses a wallet that changed the message (extra priority-fee instruction) and an unsigned one", () => {
    const b = build(p, USDC_MINT);
    const msg = b.tx.message.serialize();
    const ixs = ixsOf(b.tx);
    const changed = txOf([ixs[0], ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 200_000 }), ixs[2], ixs[3]]);
    changed.sign([syntheticKeypair("reduce/owner-1")]);
    expect(() => verifySignedReduce(changed.serialize(), msg, intent)).toThrow(SignedTxMismatch);
    expect(() => verifySignedReduce(b.tx.serialize(), msg, intent)).toThrow(/without a signature/);
  });
});

// ---- settlement math ----------------------------------------------------------------------------------------------
const fx = jupiterFixtures()[0];
const cust = (k: keyof typeof CUSTODIES) => decodeCustody(b64ToBytes(fx.accounts[CUSTODIES[k]]!));
const SOLC = cust("SOL"), USDCC = cust("USDC");
const NOW = BigInt(fx.nowSec);
const longCore = (cumOffset = 0n): PositionCore => ({
  side: "long", price: 60_000_000n, sizeUsd: 10_000_000_000n, collateralUsd: 500_000_000n,
  cumulativeInterestSnapshot: projectedCumulativeInterest(SOLC, NOW) - cumOffset,
});

describe("reduce settlement math (matches the program's DecreasePositionEvent rules)", () => {
  it("profit above fees: paid out, collateral unchanged, borrow snapshot reset", () => {
    const core = longCore(1_000_000n);
    const a = reduceAfter(core, SOLC, SOLC, 2_500_000_000n, 66_000_000n, NOW);
    expect(a.borrowFee).toBe(borrowFeeUsd(core, SOLC, NOW));
    expect(a.pnl).toBe(250_000_000n); // 10 % on $2,500
    expect(a.receive).toBe(a.pnl - a.fee);
    expect(a.core.collateralUsd).toBe(core.collateralUsd);
    expect(a.core.sizeUsd).toBe(7_500_000_000n);
    expect(a.core.price).toBe(core.price);
    expect(borrowFeeUsd(a.core, SOLC, NOW)).toBe(0n);
  });
  it("loss: loss and fees come out of the collateral, nothing paid out", () => {
    const core = longCore();
    const a = reduceAfter(core, SOLC, SOLC, 2_500_000_000n, 59_400_000n, NOW);
    expect(a.pnl).toBe(-25_000_000n); // -1 % on $2,500
    expect(a.receive).toBe(0n);
    expect(a.core.collateralUsd).toBe(core.collateralUsd + a.pnl - a.fee);
  });
  it("close fee = base bps + price-impact bps on the closed size", () => {
    const a = reduceAfter(longCore(), SOLC, SOLC, 2_500_000_000n, 60_000_000n, NOW);
    const s = SOLC.pricing.tradeImpactFeeScalar;
    const impactBps = s > 0n ? (2_500_000_000n * 10_000n + s - 1n) / s : 0n;
    expect(a.closeFee).toBe((2_500_000_000n * (SOLC.decreasePositionBps + impactBps)) / 10_000n);
    expect(a.impactFee).toBe((2_500_000_000n * impactBps) / 10_000n);
  });
  it("the liquidation price moves away from the mark for a long and for a short", () => {
    const l = previewReduce({ core: longCore(), custody: SOLC, collateralCustody: SOLC }, 5_000_000_000n, 60, fx.nowSec);
    expect(l.liqAfter).toBeLessThan(l.liqBefore);
    expect(l.distAfter).toBeGreaterThan(l.distBefore);
    expect(l.leverageAfter).toBeLessThan(l.leverageBefore);
    const short: PositionCore = { side: "short", price: 60_000_000n, sizeUsd: 10_000_000_000n, collateralUsd: 500_000_000n, cumulativeInterestSnapshot: projectedCumulativeInterest(USDCC, NOW) };
    const s = previewReduce({ core: short, custody: SOLC, collateralCustody: USDCC }, 5_000_000_000n, 60, fx.nowSec);
    expect(s.liqAfter).toBeGreaterThan(s.liqBefore);
    expect(s.distAfter).toBeGreaterThan(s.distBefore);
    expect(distanceToLiq("short", 60, s.liqAfter)).toBeCloseTo(s.distAfter, 12);
    expect(Number(liquidationPrice(short, SOLC, USDCC, { nowSec: NOW }).liquidationPrice) / 1e6).toBeCloseTo(s.liqBefore, 6);
  });
  it("refuses the whole position, zero, and a loss larger than the collateral", () => {
    expect(() => reduceAfter(longCore(), SOLC, SOLC, 10_000_000_000n, 60_000_000n, NOW)).toThrow(/smaller/);
    expect(() => reduceAfter(longCore(), SOLC, SOLC, 0n, 60_000_000n, NOW)).toThrow();
    expect(() => reduceAfter(longCore(), SOLC, SOLC, 9_000_000_000n, 50_000_000n, NOW)).toThrow(/exceed the collateral/);
    // 10x position: closing 95 % would leave $500 collateral on $500 size (ok), more leaves leverage below 1x
    const low: PositionCore = { ...longCore(), collateralUsd: 9_000_000_000n };
    expect(() => reduceAfter(low, SOLC, SOLC, 2_500_000_000n, 60_000_000n, NOW)).toThrow(/below 1x/);
  });
  it("fractionForDistance returns the smallest whole-percent share that reaches the target, null when 90 % does not", () => {
    const st = { core: longCore(), custody: SOLC, collateralCustody: SOLC };
    const base = previewReduce(st, 100_000_000n, 60, fx.nowSec).distBefore;
    const f = fractionForDistance(st, base + 0.02, 60, fx.nowSec)!;
    expect(f).toBeGreaterThan(0);
    expect(previewReduce(st, sizeForFraction(st.core.sizeUsd, f), 60, fx.nowSec).distAfter).toBeGreaterThanOrEqual(base + 0.02);
    if (f > 0.01) expect(previewReduce(st, sizeForFraction(st.core.sizeUsd, f - 0.01), 60, fx.nowSec).distAfter).toBeLessThan(base + 0.02);
    expect(fractionForDistance(st, 0.99, 60, fx.nowSec)).toBeNull();
  });
});

// ---- tracking after signing ---------------------------------------------------------------------------------------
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

// ---- owner decisions 2026-12-10: the whole position, and USDC for longs ------------------------------------------
describe("whole position (entirePosition) and USDC payout", () => {
  const sp = ref("short");
  const lp = ref("long");
  const whole = (position: PositionRef, mint: string): ReduceIntent => ({ ...intentFor(position, mint, 0n), entire: true });
  it("whole position: the same data as Jupiter's own full-close request (size 0, collateral 0, Some(true), no min out)", () => {
    const b = build(sp, USDC_MINT, { entire: true });
    const m = parseTransaction(b.tx.serialize()).message;
    const d = decodeCreateDecreasePositionMarketRequest(m.instructions[3].data);
    expect(d).toMatchObject({ collateralUsdDelta: 0n, sizeUsdDelta: 0n, entirePosition: true, jupiterMinimumOut: null });
    const api = decodeCreateDecreasePositionMarketRequest(hex(MAINNET_DATA[5]));
    expect({ c: api.collateralUsdDelta, s: api.sizeUsdDelta, e: api.entirePosition, j: api.jupiterMinimumOut }).toEqual({ c: 0n, s: 0n, e: true, j: null });
    expect(() => assertReduceIntent(b.tx.serialize(), whole(sp, USDC_MINT))).not.toThrow();
    expect(() => assertReduceIntent(build(lp, WSOL_MINT, { entire: true }).tx.serialize(), whole(lp, WSOL_MINT))).not.toThrow();
  });
  it("intent and data must agree on part vs whole", () => {
    expect(() => assertReduceIntent(build(sp, USDC_MINT, { entire: true }).tx.serialize(), intentFor(sp, USDC_MINT, SIZE / 4n))).toThrow(/close a part/);
    expect(() => assertReduceIntent(build(sp, USDC_MINT).tx.serialize(), whole(sp, USDC_MINT))).toThrow(/whole position/);
  });
  it("USDC for a long: owner's USDC account created, desiredMint USDC, request ATA in USDC; accepted", () => {
    const b = build(lp, USDC_MINT);
    const m = parseTransaction(b.tx.serialize()).message;
    expect(m.instructions.map((i) => i.programId.slice(0, 6))).toEqual(["Comput", "Comput", "AToken", "PERPHj"]);
    const ix = m.instructions[3];
    expect(ix.accounts[9].pubkey).toBe(USDC_MINT);
    expect(ix.accounts[1].pubkey).toBe(ataAddress(USDC_MINT, OWNER));
    expect(ix.accounts[6].pubkey).toBe(ataAddress(USDC_MINT, decreaseRequestPda(lp.address, 42n)));
    expect(() => assertReduceIntent(b.tx.serialize(), intentFor(lp, USDC_MINT, SIZE / 4n))).not.toThrow();
    expect(() => assertReduceIntent(build(lp, USDC_MINT, { entire: true }).tx.serialize(), whole(lp, USDC_MINT))).not.toThrow();
    // what the API built for a SOL long paid in USDC: same params shape
    const api = decodeCreateDecreasePositionMarketRequest(hex(MAINNET_DATA[6]));
    expect(api.jupiterMinimumOut).toBeNull();
  });
  it("payout token outside the rule: USDT or ETH for a SOL long, USDC for a USDT short, SOL for a short", () => {
    expect(() => assertReduceIntent(build(lp, "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB").tx.serialize(), intentFor(lp, "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", SIZE / 4n))).toThrow(/payout token/);
    expect(() => assertReduceIntent(build(lp, "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs").tx.serialize(), intentFor(lp, "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs", SIZE / 4n))).toThrow(/payout token/);
    const usdtShort = ref("short", "SOL", "USDT" as any);
    expect(() => assertReduceIntent(build(usdtShort, USDC_MINT).tx.serialize(), intentFor(usdtShort, USDC_MINT, SIZE / 4n))).toThrow(/payout token/);
    expect(() => assertReduceIntent(build(sp, WSOL_MINT).tx.serialize(), intentFor(sp, WSOL_MINT, SIZE / 4n))).toThrow(/payout token/);
  });
  it("USDC for a SOL long keeps the token path (an ATA instruction); a USDC payout without it is refused", () => {
    const ixs = ixsOf(build(lp, USDC_MINT).tx);
    expect(() => assertReduceIntent(txOf([ixs[0], ixs[1], ixs[3]]).serialize(), intentFor(lp, USDC_MINT, SIZE / 4n))).toThrow(/must be present for tokens/);
  });
  it("/api/rpc relays a whole close and a USDC payout, and refuses USDT for a long", () => {
    const b64 = (t: VersionedTransaction) => Buffer.from(t.serialize()).toString("base64");
    const cfg = { encoding: "base64", sigVerify: false };
    expect(checkTxParams("simulateTransaction", [b64(build(sp, USDC_MINT, { entire: true }).tx), cfg])).toBeNull();
    expect(checkTxParams("simulateTransaction", [b64(build(lp, USDC_MINT).tx), cfg])).toBeNull();
    expect(checkTxParams("simulateTransaction", [b64(build(lp, "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB").tx), cfg])).toMatch(/payout token/);
  });
  it("whole-position settlement: payout = collateral + PnL - fees on the full size, nothing when under water", () => {
    const core = longCore(500_000n);
    const a = closeAllAfter(core, SOLC, SOLC, 61_200_000n, NOW);
    expect(a.closeFee).toBe(closeFeeUsd(core, SOLC));
    expect(a.borrowFee).toBe(borrowFeeUsd(core, SOLC, NOW));
    expect(a.pnl).toBe(200_000_000n); // +2 % on $10,000
    expect(a.receive).toBe(core.collateralUsd + a.pnl - a.fee);
    expect(closeAllAfter(core, SOLC, SOLC, 55_000_000n, NOW).receive).toBe(0n);
    const pv = previewCloseAll({ core, custody: SOLC, collateralCustody: SOLC }, 61.2, fx.nowSec);
    expect(pv.receiveUsd).toBeCloseTo(Number(a.receive) / 1e6, 6);
  });
  it("whole-position settlement identity on two mainnet full closes paid in USDC (DecreasePositionEvent + PoolSwapEvent)", () => {
    // BTC long: collateral 2.455531, loss 0.436310, fees 0.108028 -> transferAmountUsd 1.911193; pool swap at 8 bps
    expect(2_455_531n - 436_310n - 108_028n).toBe(1_911_193n);
    expect(usdcAfterSwap(1_910_747n, 8n)).toBe(1_909_219n);
    // SOL long: collateral 9.956501, loss 1.813355, fees 0.043175 -> 8.099971; pool swap at 12 bps
    expect(9_956_501n - 1_813_355n - 43_175n).toBe(8_099_971n);
    expect(usdcAfterSwap(8_099_970n, 12n)).toBe(8_090_251n);
  });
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

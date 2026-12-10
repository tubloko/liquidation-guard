// B7/B8: byte parity of the add-collateral builder with mainnet transactions and with the SP2 simulated messages,
// and the guard rejecting tampered transactions. Fixtures: test/fixtures/sp2/add-collateral.json (recorded from mainnet).
//
// The fixture holds no real wallet (scrubbed by a script in the private app; keys from test/synthetic.ts): in the landed transactions and the
// simulated messages, every signer, owner, fee payer, transfer target and lookup table was replaced by a synthetic key,
// and every account derived from one (position PDA, position-request PDA, ATAs) was re-derived from it. The parity
// checks below therefore compare our builder, fed the substituted inputs read from the fixture, with the substituted
// reference bytes: instruction data, account order, signer/writable flags and the message layout are the real ones;
// only the 32-byte keys (and the landed txs' blockhash and signatures) differ from what landed on chain.
import { describe, expect, it } from "vitest";
import { ComputeBudgetProgram, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { readFixture } from "./helpers.ts";
import { syntheticKey } from "./synthetic.ts";
import { b64ToBytes } from "../src/jupiter/bytes.ts";
import { parseMessage, parseTransaction, bytesToB64 } from "../src/tx/wire.ts";
import { decodeCreateIncreasePositionMarketRequest, encodeCreateIncreasePositionMarketRequest } from "../src/tx/encode.ts";
import { buildAddCollateralTx, buildIncreaseRequestIx, ataAddress, positionRequestPda, type PositionRef } from "../src/tx/build.ts";
import { assertOnlyExpectedInstructions, type Intent } from "../src/tx/guard.ts";
import { checkStructure } from "../src/tx/structural.ts";
import { b58decode, b58encode } from "../src/tx/base58.ts";
import { PERPS_PROGRAM_ID, USDC_MINT, WSOL_MINT } from "../src/tx/constants.ts";

const fx = readFixture("sp2", "add-collateral.json") as {
  landed: { signature: string; transactionBase64: string; swapLeg: boolean; loadedAddresses: { writable: string[]; readonly: string[] } }[];
  simulated: { position: string; owner: string; side: "long" | "short"; inputMint: string; amount: string; priceSlippage: string; counter: string; positionRequest: string; positionRequestAta: string; messageBase64: string }[];
};

function perpsIxOf(bytes: Uint8Array, isMessage = false, loaded?: { writable: string[]; readonly: string[] }) {
  const m = isMessage ? parseMessage(bytes, loaded) : parseTransaction(bytes, loaded).message;
  const ix = m.instructions.find((i) => i.programId === PERPS_PROGRAM_ID)!;
  return { m, ix };
}
function positionFrom(ix: ReturnType<typeof perpsIxOf>["ix"], side: "long" | "short"): PositionRef {
  const a = ix.accounts.map((x) => x.pubkey);
  return { owner: a[0], pool: a[3], address: a[4], custody: a[7], collateralCustody: a[8], side };
}

describe("base58 and wire parser", () => {
  it("base58 round-trips and matches web3.js", () => {
    for (const k of [PERPS_PROGRAM_ID, WSOL_MINT, "11111111111111111111111111111111"]) {
      expect(b58encode(b58decode(k))).toBe(k);
      expect(b58encode(new PublicKey(k).toBytes())).toBe(k);
    }
  });
  it("parses every landed fixture and the Perps instruction matches web3.js decoding", () => {
    for (const l of fx.landed) {
      const bytes = b64ToBytes(l.transactionBase64);
      const tx = VersionedTransaction.deserialize(bytes);
      const { m, ix } = perpsIxOf(bytes, false, l.loadedAddresses);
      expect(m.staticKeys).toEqual(tx.message.staticAccountKeys.map((k) => k.toBase58()));
      const ci = tx.message.compiledInstructions.find((i) => tx.message.staticAccountKeys[i.programIdIndex].toBase58() === PERPS_PROGRAM_ID)!;
      expect(Array.from(ix.data)).toEqual(Array.from(ci.data));
      ix.accounts.forEach((a, k) => {
        const lk = tx.message.getAccountKeys({ accountKeysFromLookups: { writable: l.loadedAddresses.writable.map((x) => new PublicKey(x)), readonly: l.loadedAddresses.readonly.map((x) => new PublicKey(x)) } });
        expect(a.pubkey).toBe(lk.get(ci.accountKeyIndexes[k])!.toBase58());
        expect(a.isSigner).toBe(tx.message.isAccountSigner(ci.accountKeyIndexes[k]));
        expect(a.isWritable).toBe(tx.message.isAccountWritable(ci.accountKeyIndexes[k]));
      });
    }
  });
});

describe("B7 builder parity with mainnet createIncreasePositionMarketRequest (sizeUsdDelta = 0)", () => {
  for (const l of fx.landed) {
    it(`${l.signature.slice(0, 10)}${l.swapLeg ? " (swap leg: encoder only)" : ""}`, () => {
      const { ix } = perpsIxOf(b64ToBytes(l.transactionBase64), false, l.loadedAddresses);
      const args = decodeCreateIncreasePositionMarketRequest(ix.data);
      expect(args.sizeUsdDelta).toBe(0n);
      // Encoder parity holds for all four, including the swap one.
      expect(Array.from(encodeCreateIncreasePositionMarketRequest(args))).toEqual(Array.from(ix.data));
      if (l.swapLeg) {
        expect(args.jupiterMinimumOut).not.toBeNull();
        return;
      }
      const position = positionFrom(ix, args.side);
      const ours = buildIncreaseRequestIx({ position, inputMint: ix.accounts[9].pubkey, amount: args.collateralTokenDelta, priceSlippage: args.priceSlippage, counter: args.counter });
      expect(Array.from(ours.data)).toEqual(Array.from(ix.data));
      expect(ours.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable])).toEqual(ix.accounts.map((a) => [a.pubkey, a.isSigner, a.isWritable]));
    });
  }
  it("structural check rejects the landed fixtures (bot fee payer + co-signer, or swap leg): our app only signs owner = fee payer", () => {
    for (const l of fx.landed) expect(() => checkStructure(parseTransaction(b64ToBytes(l.transactionBase64)).message)).toThrow(/guard/);
  });
});

describe("B7 full-message parity with the SP2 simulated transactions (which simulated OK on mainnet)", () => {
  for (const s of fx.simulated) {
    it(`${s.side} ${s.inputMint === WSOL_MINT ? "SOL" : "USDC"} ${s.position.slice(0, 8)}`, () => {
      const msg = b64ToBytes(s.messageBase64);
      const { ix } = perpsIxOf(msg, true);
      const position = positionFrom(ix, s.side);
      expect(position.owner).toBe(s.owner);
      const { tx, positionRequest, positionRequestAta } = buildAddCollateralTx({
        position, inputMint: s.inputMint, amount: BigInt(s.amount), priceSlippage: BigInt(s.priceSlippage), counter: BigInt(s.counter),
        recentBlockhash: PublicKey.default.toBase58(), computeUnitLimit: 200_000, microLamportsPerCu: 100_000,
      });
      expect(bytesToB64(tx.message.serialize())).toBe(s.messageBase64);
      expect(positionRequest).toBe(s.positionRequest);
      expect(positionRequestAta).toBe(s.positionRequestAta);
      const g = assertOnlyExpectedInstructions(msg, intentFor(s), { isMessage: true });
      expect(g.path).toBe(s.inputMint === WSOL_MINT ? "sol" : "stable");
    });
  }
});

// ---- B8: tampered transactions -------------------------------------------------------------------------------------
const sol = fx.simulated.find((s) => s.inputMint === WSOL_MINT)!;
const usdc = fx.simulated.find((s) => s.inputMint === USDC_MINT)!;
function intentFor(s: (typeof fx.simulated)[number]): Intent {
  const { ix } = perpsIxOf(b64ToBytes(s.messageBase64), true);
  const ps = BigInt(s.priceSlippage);
  return { wallet: s.owner, position: positionFrom(ix, s.side), inputMint: s.inputMint, amount: BigInt(s.amount), slippage: { min: ps - 1_000_000n, max: ps + 1_000_000n } };
}
const BH = PublicKey.default.toBase58();
function txFromIxs(payer: string, ixs: TransactionInstruction[]): Uint8Array {
  const msg = new TransactionMessage({ payerKey: new PublicKey(payer), recentBlockhash: BH, instructions: ixs }).compileToV0Message();
  return new VersionedTransaction(msg).serialize();
}
function goodIxs(s: (typeof fx.simulated)[number], patch: Partial<{ amount: bigint; counter: bigint; priceSlippage: bigint }> = {}) {
  const it = intentFor(s);
  const { tx } = buildAddCollateralTx({
    position: it.position, inputMint: s.inputMint, amount: patch.amount ?? BigInt(s.amount), priceSlippage: patch.priceSlippage ?? BigInt(s.priceSlippage),
    counter: patch.counter ?? BigInt(s.counter), recentBlockhash: BH,
  });
  const m = tx.message;
  return m.compiledInstructions.map((ci) => new TransactionInstruction({
    programId: m.staticAccountKeys[ci.programIdIndex],
    keys: ci.accountKeyIndexes.map((k) => ({ pubkey: m.staticAccountKeys[k], isSigner: m.isAccountSigner(k), isWritable: m.isAccountWritable(k) })),
    data: Buffer.from(ci.data),
  }));
}
const ATTACKER = syntheticKey("test/attacker");

describe("B8 guard: accepts the genuine transactions", () => {
  it("SOL path and USDC path, as full signed-shape transactions", () => {
    expect(assertOnlyExpectedInstructions(txFromIxs(sol.owner, goodIxs(sol)), intentFor(sol)).path).toBe("sol");
    expect(assertOnlyExpectedInstructions(txFromIxs(usdc.owner, goodIxs(usdc)), intentFor(usdc)).path).toBe("stable");
  });
});

describe("B8 guard: rejects tampered transactions", () => {
  const reject = (bytes: Uint8Array, s = usdc, re: RegExp = /guard/) => expect(() => assertOnlyExpectedInstructions(bytes, intentFor(s))).toThrow(re);

  it("extra instruction (an additional System transfer)", () => {
    const ixs = goodIxs(usdc);
    ixs.push(SystemProgram.transfer({ fromPubkey: new PublicKey(usdc.owner), toPubkey: new PublicKey(ATTACKER), lamports: 1n }));
    reject(txFromIxs(usdc.owner, ixs), usdc, /sequence/);
  });
  it("wrong program (Memo inserted)", () => {
    const ixs = goodIxs(usdc);
    ixs.splice(2, 0, new TransactionInstruction({ programId: new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"), keys: [], data: Buffer.from("x") }));
    reject(txFromIxs(usdc.owner, ixs), usdc, /program not allowed/);
  });
  it("wrong discriminator (another Perps instruction)", () => {
    const ixs = goodIxs(usdc);
    const d = Buffer.from(ixs[2].data);
    d[0] ^= 0xff;
    ixs[2] = new TransactionInstruction({ programId: ixs[2].programId, keys: ixs[2].keys, data: d });
    reject(txFromIxs(usdc.owner, ixs), usdc, /not createIncreasePositionMarketRequest/);
  });
  it("foreign transfer target on the SOL path", () => {
    const ixs = goodIxs(sol);
    ixs[3] = SystemProgram.transfer({ fromPubkey: new PublicKey(sol.owner), toPubkey: new PublicKey(ATTACKER), lamports: BigInt(sol.amount) });
    reject(txFromIxs(sol.owner, ixs), sol, /owner's own wSOL/);
  });
  it("foreign fee payer", () => {
    reject(txFromIxs(ATTACKER, goodIxs(usdc)), usdc, /one signer|fee payer/);
  });
  it("sizeUsdDelta != 0 (opens/enlarges a position)", () => {
    const ixs = goodIxs(usdc);
    const a = decodeCreateIncreasePositionMarketRequest(Uint8Array.from(ixs[2].data));
    ixs[2] = new TransactionInstruction({ programId: ixs[2].programId, keys: ixs[2].keys, data: Buffer.from(encodeCreateIncreasePositionMarketRequest({ ...a, sizeUsdDelta: 1_000_000n })) });
    reject(txFromIxs(usdc.owner, ixs), usdc, /sizeUsdDelta/);
  });
  it("swap leg (jupiterMinimumOut set)", () => {
    const ixs = goodIxs(usdc);
    const a = decodeCreateIncreasePositionMarketRequest(Uint8Array.from(ixs[2].data));
    ixs[2] = new TransactionInstruction({ programId: ixs[2].programId, keys: ixs[2].keys, data: Buffer.from(encodeCreateIncreasePositionMarketRequest({ ...a, jupiterMinimumOut: 1n })) });
    reject(txFromIxs(usdc.owner, ixs), usdc, /swap leg/);
  });
  it("amount differs from what the user entered", () => {
    reject(txFromIxs(usdc.owner, goodIxs(usdc, { amount: BigInt(usdc.amount) * 10n })), usdc, /amount/);
  });
  it("priceSlippage outside the band", () => {
    reject(txFromIxs(usdc.owner, goodIxs(usdc, { priceSlippage: 1n })), usdc, /priceSlippage/);
  });
  it("request account not derived from (position, counter)", () => {
    const ixs = goodIxs(usdc);
    const keys = ixs[2].keys.map((k, i) => (i === 5 ? { ...k, pubkey: new PublicKey(ATTACKER) } : k));
    ixs[2] = new TransactionInstruction({ programId: ixs[2].programId, keys, data: Buffer.from(ixs[2].data) });
    reject(txFromIxs(usdc.owner, ixs), usdc, /positionRequest/);
  });
  it("a different position than the one the user picked", () => {
    const it2 = intentFor(usdc);
    const other = fx.simulated.find((s) => s.inputMint === USDC_MINT && s.position !== usdc.position)!;
    // Same owner is required for the tx to be signable; swap the position account only.
    const ixs = goodIxs(usdc);
    const keys = ixs[2].keys.map((k, i) => (i === 4 ? { ...k, pubkey: new PublicKey(other.position) } : k));
    ixs[2] = new TransactionInstruction({ programId: ixs[2].programId, keys, data: Buffer.from(ixs[2].data) });
    expect(() => assertOnlyExpectedInstructions(txFromIxs(usdc.owner, ixs), it2)).toThrow(/position/);
  });
  it("compute-unit price fee bomb", () => {
    const ixs = goodIxs(usdc);
    ixs[1] = ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000_000 });
    reject(txFromIxs(usdc.owner, ixs), usdc, /compute unit price/);
  });
  it("wSOL CloseAccount sending the lamports elsewhere", () => {
    const ixs = goodIxs(sol);
    const keys = ixs[6].keys.map((k, i) => (i === 1 ? { pubkey: new PublicKey(ATTACKER), isSigner: false, isWritable: true } : k));
    ixs[6] = new TransactionInstruction({ programId: ixs[6].programId, keys, data: Buffer.from(ixs[6].data) });
    reject(txFromIxs(sol.owner, ixs), sol, /CloseAccount/);
  });
  it("connected wallet is not the owner", () => {
    const it2 = { ...intentFor(usdc), wallet: ATTACKER };
    expect(() => assertOnlyExpectedInstructions(txFromIxs(usdc.owner, goodIxs(usdc)), it2)).toThrow(/owner/);
  });
  it("garbage bytes", () => {
    expect(() => assertOnlyExpectedInstructions(Uint8Array.from([1, 2, 3]), intentFor(usdc))).toThrow(/parse/);
  });
});

describe("derivations", () => {
  it("request PDA / ATA match the SP2 simulation records", () => {
    for (const s of fx.simulated) {
      expect(positionRequestPda(s.position, BigInt(s.counter))).toBe(s.positionRequest);
      expect(ataAddress(s.inputMint, s.positionRequest)).toBe(s.positionRequestAta);
    }
  });
});

// ---- H1: the signed bytes must be the guarded bytes ----------------------------------------------------------------
import { Keypair } from "@solana/web3.js";
import { SignedTxMismatch, verifySignedTransaction, describeMessageDiff } from "../src/tx/signed.ts";

describe("H1 signed transaction = guarded transaction", () => {
  // A throwaway keypair as owner, so the test can really sign. The guard only needs a consistent intent.
  const kp = Keypair.generate();
  const owner = kp.publicKey.toBase58();
  const base = intentFor(usdc);
  const intent: Intent = { ...base, wallet: owner, position: { ...base.position, owner } };
  const build = () =>
    buildAddCollateralTx({ position: intent.position, inputMint: usdc.inputMint, amount: BigInt(usdc.amount), priceSlippage: BigInt(usdc.priceSlippage), counter: BigInt(usdc.counter), recentBlockhash: BH }).tx;

  it("accepts the same message, signed; returns the fee payer signature", () => {
    const tx = build();
    const guarded = assertOnlyExpectedInstructions(tx.serialize(), intent).message.bytes;
    tx.sign([kp]);
    const v = verifySignedTransaction(tx.serialize(), guarded, intent);
    expect(v.signature).toBe(b58encode(tx.signatures[0]));
    expect(v.base64).toBe(bytesToB64(tx.serialize()));
  });
  it("refuses an unsigned transaction", () => {
    const tx = build();
    const guarded = assertOnlyExpectedInstructions(tx.serialize(), intent).message.bytes;
    expect(() => verifySignedTransaction(tx.serialize(), guarded, intent)).toThrow(/without a signature/);
  });
  it("refuses when the wallet appended an instruction (e.g. a protective assertion) and names the change", () => {
    const tx = build();
    const guarded = assertOnlyExpectedInstructions(tx.serialize(), intent).message.bytes;
    const ixs = goodIxs(usdc).map((ix) => new TransactionInstruction({ programId: ix.programId, data: ix.data, keys: ix.keys.map((k) => (k.pubkey.toBase58() === usdc.owner ? { ...k, pubkey: kp.publicKey } : k)) }));
    ixs.push(new TransactionInstruction({ programId: new PublicKey("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95"), keys: [], data: Buffer.from([1]) }));
    const msg = new TransactionMessage({ payerKey: kp.publicKey, recentBlockhash: BH, instructions: ixs }).compileToV0Message();
    const changed = new VersionedTransaction(msg);
    changed.sign([kp]);
    let err: unknown;
    try {
      verifySignedTransaction(changed.serialize(), guarded, intent);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(SignedTxMismatch);
    expect((err as Error).message).toMatch(/instructions/);
    expect((err as Error).message).toMatch(/Nothing was sent/);
  });
  it("refuses a raised priority fee (same instruction count, different data)", () => {
    const tx = build();
    const guarded = assertOnlyExpectedInstructions(tx.serialize(), intent).message.bytes;
    const fee = buildAddCollateralTx({ position: intent.position, inputMint: usdc.inputMint, amount: BigInt(usdc.amount), priceSlippage: BigInt(usdc.priceSlippage), counter: BigInt(usdc.counter), recentBlockhash: BH, microLamportsPerCu: 7 }).tx;
    fee.sign([kp]);
    expect(() => verifySignedTransaction(fee.serialize(), guarded, intent)).toThrow(/instruction 2 has different data/);
  });
  it("refuses a new blockhash", () => {
    const tx = build();
    const guarded = assertOnlyExpectedInstructions(tx.serialize(), intent).message.bytes;
    const other = buildAddCollateralTx({ position: intent.position, inputMint: usdc.inputMint, amount: BigInt(usdc.amount), priceSlippage: BigInt(usdc.priceSlippage), counter: BigInt(usdc.counter), recentBlockhash: ATTACKER }).tx;
    other.sign([kp]);
    expect(() => verifySignedTransaction(other.serialize(), guarded, intent)).toThrow(/blockhash/);
  });
  it("describeMessageDiff says 'message bytes differ' for identical parses", () => {
    const m = parseMessage(build().message.serialize());
    expect(describeMessageDiff(m, m)).toBe("message bytes differ");
  });
});

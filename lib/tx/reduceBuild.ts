// Builds the "reduce part of a position" transaction for an existing Jupiter Perps position (docs/jupiter-partial-close.md):
//   ComputeBudget limit + price, [stables: Associated Token CreateIdempotent (the owner's account for the token paid out)],
//   createDecreasePositionMarketRequest (sizeUsdDelta > 0, collateralUsdDelta = 0, no swap, not the entire position).
// SOL: no token account is created. The keeper's closePositionRequest3 pays SOL out as native SOL (observed on mainnet),
// and the request does not need the owner's wSOL account to exist (simulated), so an empty wSOL account is not left behind.
// The same instruction and accounts as Jupiter's own perps-api builder and 21 observed mainnet requests; Jupiter's
// keeper executes it (decreasePosition4) and closes the request (closePositionRequest3). Nothing else. Never signs.
import { ComputeBudgetProgram, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID, DEFAULT_CU_LIMIT, DEFAULT_CU_PRICE_MICROLAMPORTS, EVENT_AUTHORITY, PERPS_PROGRAM_ID, TOKEN_PROGRAM_ID, WSOL_MINT } from "./constants";
import { PROGRAM, ataAddress, perpetualsPda, type PositionRef } from "./build";
import { encodeCreateDecreasePositionMarketRequest, type Side } from "./encode";

const enc = new TextEncoder();
const pk = (s: string) => new PublicKey(s);

/** Request PDA of a DECREASE: ["position_request", position, counter u64 LE, [2]] (2 = RequestChange::Decrease; 21/21 mainnet requests). */
export function decreaseRequestPda(position: string, counter: bigint): string {
  const c = new Uint8Array(8);
  new DataView(c.buffer).setBigUint64(0, counter, true);
  return PublicKey.findProgramAddressSync([enc.encode("position_request"), pk(position).toBytes(), c, Uint8Array.from([2])], PROGRAM)[0].toBase58();
}

export interface ReduceArgs {
  position: PositionRef;
  /** Token paid out = the position's collateral token (no swap). */
  desiredMint: string;
  sizeUsdDelta: bigint;
  priceSlippage: bigint;
  counter: bigint;
  recentBlockhash: string;
  computeUnitLimit?: number;
  microLamportsPerCu?: number;
}

export function ataCreateIdempotentIx(payer: string, owner: string, mint: string): TransactionInstruction {
  return new TransactionInstruction({
    programId: pk(ASSOCIATED_TOKEN_PROGRAM_ID),
    keys: [
      { pubkey: pk(payer), isSigner: true, isWritable: true },
      { pubkey: pk(ataAddress(mint, owner)), isSigner: false, isWritable: true },
      { pubkey: pk(owner), isSigner: false, isWritable: false },
      { pubkey: pk(mint), isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: pk(TOKEN_PROGRAM_ID), isSigner: false, isWritable: false },
    ],
    data: Uint8Array.from([1]) as any,
  });
}

export function buildDecreaseRequestIx(a: Omit<ReduceArgs, "recentBlockhash">): TransactionInstruction {
  const p = a.position;
  const request = decreaseRequestPda(p.address, a.counter);
  const m = (k: string, w = false, s = false) => ({ pubkey: pk(k), isSigner: s, isWritable: w });
  // IDL order. `position` is read-only here: the request only records the change; the keeper's decreasePosition4 writes it.
  const keys = [
    m(p.owner, true, true),
    m(ataAddress(a.desiredMint, p.owner), true), // receivingAccount
    m(perpetualsPda()),
    m(p.pool),
    m(p.address),
    m(request, true),
    m(ataAddress(a.desiredMint, request), true),
    m(p.custody),
    m(p.collateralCustody),
    m(a.desiredMint),
    m(PERPS_PROGRAM_ID), // referral = None (Anchor optional account -> program id)
    m(TOKEN_PROGRAM_ID),
    m(ASSOCIATED_TOKEN_PROGRAM_ID),
    m(SystemProgram.programId.toBase58()),
    m(EVENT_AUTHORITY),
    m(PERPS_PROGRAM_ID),
  ];
  const data = encodeCreateDecreasePositionMarketRequest({
    collateralUsdDelta: 0n, sizeUsdDelta: a.sizeUsdDelta, priceSlippage: a.priceSlippage, jupiterMinimumOut: null, entirePosition: null, counter: a.counter,
  });
  return new TransactionInstruction({ programId: PROGRAM, keys, data: data as any });
}

export function buildReduceTx(a: ReduceArgs): { tx: VersionedTransaction; positionRequest: string; positionRequestAta: string; receivingAccount: string } {
  if (a.sizeUsdDelta <= 0n) throw new Error("size to close must be > 0");
  const ixs = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: a.computeUnitLimit ?? DEFAULT_CU_LIMIT }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: a.microLamportsPerCu ?? DEFAULT_CU_PRICE_MICROLAMPORTS }),
    ...(a.desiredMint === WSOL_MINT ? [] : [ataCreateIdempotentIx(a.position.owner, a.position.owner, a.desiredMint)]),
    buildDecreaseRequestIx(a),
  ];
  const msg = new TransactionMessage({ payerKey: pk(a.position.owner), recentBlockhash: a.recentBlockhash, instructions: ixs }).compileToV0Message();
  const positionRequest = decreaseRequestPda(a.position.address, a.counter);
  return {
    tx: new VersionedTransaction(msg),
    positionRequest,
    positionRequestAta: ataAddress(a.desiredMint, positionRequest),
    receivingAccount: ataAddress(a.desiredMint, a.position.owner),
  };
}

/** priceSlippage (USD x1e6) for a DECREASE: long = min acceptable price, short = max acceptable price (opposite of an increase). */
export function reduceSlippageBound(side: Side, mark: number, fraction: number): bigint {
  const p = mark * (side === "long" ? 1 - fraction : 1 + fraction);
  if (!(p > 0) || !Number.isFinite(p)) throw new Error("bad mark price");
  return BigInt(Math.round(p * 1e6));
}

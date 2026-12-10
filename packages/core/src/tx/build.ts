// Builds the add-collateral transaction for an existing Jupiter Perps position (ported from spike SP2, without
// @solana/spl-token): ComputeBudget limit + price, [wSOL: create ATA idempotent, transfer, SyncNative],
// createIncreasePositionMarketRequest (sizeUsdDelta = 0, no swap), [wSOL: CloseAccount]. Nothing else. Never signs.
import { ComputeBudgetProgram, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID, DEFAULT_CU_LIMIT, DEFAULT_CU_PRICE_MICROLAMPORTS, EVENT_AUTHORITY, PERPS_PROGRAM_ID,
  TOKEN_PROGRAM_ID, WSOL_MINT,
} from "./constants.ts";
import { encodeCreateIncreasePositionMarketRequest, type Side } from "./encode.ts";

const enc = new TextEncoder();
const pk = (s: string) => new PublicKey(s);
export const PROGRAM = pk(PERPS_PROGRAM_ID);
const TOKEN = pk(TOKEN_PROGRAM_ID);
const ATA = pk(ASSOCIATED_TOKEN_PROGRAM_ID);

export const perpetualsPda = (): string => PublicKey.findProgramAddressSync([enc.encode("perpetuals")], PROGRAM)[0].toBase58();

export function positionRequestPda(position: string, counter: bigint): string {
  const c = new Uint8Array(8);
  new DataView(c.buffer).setBigUint64(0, counter, true);
  return PublicKey.findProgramAddressSync([enc.encode("position_request"), pk(position).toBytes(), c, Uint8Array.from([1])], PROGRAM)[0].toBase58();
}

/** Associated token address (allowOwnerOffCurve: the request PDA owns one). */
export function ataAddress(mint: string, owner: string): string {
  return PublicKey.findProgramAddressSync([pk(owner).toBytes(), TOKEN.toBytes(), pk(mint).toBytes()], ATA)[0].toBase58();
}

export interface PositionRef {
  address: string;
  owner: string;
  pool: string;
  custody: string;
  collateralCustody: string;
  side: Side;
}

export interface AddCollateralArgs {
  position: PositionRef;
  inputMint: string;
  amount: bigint;
  priceSlippage: bigint;
  counter: bigint;
  recentBlockhash: string;
  computeUnitLimit?: number;
  microLamportsPerCu?: number;
}

export function buildIncreaseRequestIx(a: Omit<AddCollateralArgs, "recentBlockhash">): TransactionInstruction {
  const p = a.position;
  const request = positionRequestPda(p.address, a.counter);
  const m = (k: string, w = false, s = false) => ({ pubkey: pk(k), isSigner: s, isWritable: w });
  const keys = [
    m(p.owner, true, true),
    m(ataAddress(a.inputMint, p.owner), true),
    m(perpetualsPda()),
    m(p.pool),
    m(p.address, true),
    m(request, true),
    m(ataAddress(a.inputMint, request), true),
    m(p.custody),
    m(p.collateralCustody),
    m(a.inputMint),
    m(PERPS_PROGRAM_ID), // referral = None (Anchor optional account -> program id)
    m(TOKEN_PROGRAM_ID),
    m(ASSOCIATED_TOKEN_PROGRAM_ID),
    m(SystemProgram.programId.toBase58()),
    m(EVENT_AUTHORITY),
    m(PERPS_PROGRAM_ID),
  ];
  const data = encodeCreateIncreasePositionMarketRequest({
    sizeUsdDelta: 0n, collateralTokenDelta: a.amount, side: p.side, priceSlippage: a.priceSlippage, jupiterMinimumOut: null, counter: a.counter,
  });
  return new TransactionInstruction({ programId: PROGRAM, keys, data: data as any });
}

export function buildAddCollateralTx(a: AddCollateralArgs): { tx: VersionedTransaction; positionRequest: string; positionRequestAta: string } {
  if (a.amount <= 0n) throw new Error("amount must be > 0");
  const owner = pk(a.position.owner);
  const funding = pk(ataAddress(a.inputMint, a.position.owner));
  const ixs: TransactionInstruction[] = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: a.computeUnitLimit ?? DEFAULT_CU_LIMIT }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: a.microLamportsPerCu ?? DEFAULT_CU_PRICE_MICROLAMPORTS }),
  ];
  const isSol = a.inputMint === WSOL_MINT;
  if (isSol) {
    // Associated Token CreateIdempotent: payer, ata, wallet, mint, system, token.
    ixs.push(new TransactionInstruction({
      programId: ATA,
      keys: [
        { pubkey: owner, isSigner: true, isWritable: true },
        { pubkey: funding, isSigner: false, isWritable: true },
        { pubkey: owner, isSigner: false, isWritable: false },
        { pubkey: pk(WSOL_MINT), isSigner: false, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        { pubkey: TOKEN, isSigner: false, isWritable: false },
      ],
      data: Uint8Array.from([1]) as any,
    }));
    ixs.push(SystemProgram.transfer({ fromPubkey: owner, toPubkey: funding, lamports: a.amount }));
    ixs.push(new TransactionInstruction({ programId: TOKEN, keys: [{ pubkey: funding, isSigner: false, isWritable: true }], data: Uint8Array.from([17]) as any }));
  }
  ixs.push(buildIncreaseRequestIx(a));
  if (isSol)
    ixs.push(new TransactionInstruction({
      programId: TOKEN,
      keys: [
        { pubkey: funding, isSigner: false, isWritable: true },
        { pubkey: owner, isSigner: false, isWritable: true },
        { pubkey: owner, isSigner: true, isWritable: false },
      ],
      data: Uint8Array.from([9]) as any,
    }));
  const msg = new TransactionMessage({ payerKey: owner, recentBlockhash: a.recentBlockhash, instructions: ixs }).compileToV0Message();
  const positionRequest = positionRequestPda(a.position.address, a.counter);
  return { tx: new VersionedTransaction(msg), positionRequest, positionRequestAta: ataAddress(a.inputMint, positionRequest) };
}

/** priceSlippage (USD x1e6): long = max acceptable price, short = min acceptable price. */
export function slippageBound(side: Side, mark: number, fraction: number): bigint {
  const p = mark * (side === "long" ? 1 + fraction : 1 - fraction);
  if (!(p > 0) || !Number.isFinite(p)) throw new Error("bad mark price");
  return BigInt(Math.round(p * 1e6));
}

/** Random u64 counter for the request PDA. */
export function randomCounter(): bigint {
  const b = new Uint8Array(8);
  crypto.getRandomValues(b);
  return new DataView(b.buffer).getBigUint64(0, true);
}

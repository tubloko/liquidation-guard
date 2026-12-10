// assertReduceIntent: the last check before the wallet is called for a reduce. Parses the exact bytes that will be
// signed, applies the structural allow-list (reduceStructural.ts), then checks every account and argument against the
// user's intent, deriving each PDA / ATA independently of the builder.
import { ASSOCIATED_TOKEN_PROGRAM_ID, EVENT_AUTHORITY, PERPS_PROGRAM_ID, SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID } from "./constants.ts";
import { ataAddress, perpetualsPda, type PositionRef } from "./build.ts";
import { decreaseRequestPda } from "./reduceBuild.ts";
import { allowedPayoutMints, checkReduceStructure, type ReduceStructuralSummary } from "./reduceStructural.ts";
import { TxRejected } from "./structural.ts";
import { parseMessage, parseTransaction, type WireMessage } from "./wire.ts";
import { verifySignedBytes } from "./signed.ts";

export interface ReduceIntent {
  /** Connected wallet = position owner = fee payer. */
  wallet: string;
  /** Position as re-read from chain right before building. */
  position: PositionRef;
  /** What the keeper pays out: the collateral custody's mint, or USDC for a long. */
  desiredMint: string;
  /** Whole position (entirePosition true, size 0 in the data) or a part. */
  entire: boolean;
  /** Exact size to close for a part, USD x1e6, below the position size; 0 for the whole position. */
  sizeUsdDelta: bigint;
  /** Position size at the fresh read, USD x1e6. */
  sizeUsdBefore: bigint;
  /** Acceptable priceSlippage range (USD x1e6), inclusive. */
  slippage: { min: bigint; max: bigint };
}

export interface ReduceGuardResult extends ReduceStructuralSummary {
  positionRequest: string;
  positionRequestAta: string;
  receivingAccount: string;
  message: WireMessage;
}

const fail = (m: string): never => {
  throw new TxRejected(m);
};

export const REDUCE_ACCOUNT_NAMES = [
  "owner", "receivingAccount", "perpetuals", "pool", "position", "positionRequest", "positionRequestAta", "custody", "collateralCustody",
  "desiredMint", "referral", "tokenProgram", "associatedTokenProgram", "systemProgram", "eventAuthority", "program",
] as const;

/** `bytes` = a serialized VersionedTransaction (signatures + message) or a bare message. */
export function assertReduceIntent(bytes: Uint8Array, intent: ReduceIntent, opts: { isMessage?: boolean } = {}): ReduceGuardResult {
  let m: WireMessage;
  try {
    m = opts.isMessage ? parseMessage(bytes) : parseTransaction(bytes).message;
  } catch (e) {
    return fail(`cannot parse transaction (${(e as Error).message})`);
  }
  const s = checkReduceStructure(m);
  const p = intent.position;
  if (p.owner !== intent.wallet) fail("connected wallet is not the position owner");
  if (s.feePayer !== intent.wallet) fail("fee payer is not the connected wallet");
  const prm = s.params;
  if (intent.entire) {
    if (prm.entirePosition !== true || prm.sizeUsdDelta !== 0n) fail("you chose to close the whole position");
  } else {
    if (prm.entirePosition !== null) fail("you chose to close a part, not the whole position");
    if (prm.sizeUsdDelta !== intent.sizeUsdDelta) fail("size to close does not match what you chose");
    if (prm.sizeUsdDelta >= intent.sizeUsdBefore) fail("size to close must be smaller than the position");
  }
  if (!allowedPayoutMints(p.collateralCustody).includes(intent.desiredMint)) fail("payout token must be the collateral token, or USDC for a long");
  if (prm.priceSlippage < intent.slippage.min || prm.priceSlippage > intent.slippage.max) fail("price bound outside the allowed band around the mark");

  const receiving = ataAddress(intent.desiredMint, intent.wallet);
  const request = decreaseRequestPda(p.address, prm.counter);
  const requestAta = ataAddress(intent.desiredMint, request);
  // [pubkey, writable, signer] in IDL order.
  const expected: [string, boolean, boolean][] = [
    [intent.wallet, true, true],
    [receiving, true, false],
    [perpetualsPda(), false, false],
    [p.pool, false, false],
    [p.address, false, false],
    [request, true, false],
    [requestAta, true, false],
    [p.custody, false, false],
    [p.collateralCustody, false, false],
    [intent.desiredMint, false, false],
    [PERPS_PROGRAM_ID, false, false],
    [TOKEN_PROGRAM_ID, false, false],
    [ASSOCIATED_TOKEN_PROGRAM_ID, false, false],
    [SYSTEM_PROGRAM_ID, false, false],
    [EVENT_AUTHORITY, false, false],
    [PERPS_PROGRAM_ID, false, false],
  ];
  s.perpsIx.accounts.forEach((a, i) => {
    const [k, w, sg] = expected[i];
    const name = REDUCE_ACCOUNT_NAMES[i];
    if (a.pubkey !== k) fail(`account ${i} (${name}) is ${a.pubkey}, expected ${k}`);
    if (w && !a.isWritable) fail(`account ${i} (${name}) must be writable`);
    if (!w && a.isWritable) fail(`account ${i} (${name}) must not be writable`);
    if (sg !== a.isSigner) fail(`account ${i} (${name}) signer flag mismatch`);
  });
  // Every writable account in the whole message must be one we expect to change. The position itself is NOT writable.
  const allowedWritable = new Set([intent.wallet, receiving, request, requestAta]);
  m.staticKeys.forEach((k, i) => {
    const writable = i < m.numRequiredSignatures ? i < m.numRequiredSignatures - m.numReadonlySigned : i < m.staticKeys.length - m.numReadonlyUnsigned;
    if (writable && !allowedWritable.has(k)) fail(`unexpected writable account ${k}`);
  });
  return { ...s, positionRequest: request, positionRequestAta: requestAta, receivingAccount: receiving, message: m };
}

/** Signed bytes must carry the guarded message byte for byte; the guard runs again on the signed transaction. */
export function verifySignedReduce(signed: Uint8Array, guardedMessage: Uint8Array, intent: ReduceIntent) {
  return verifySignedBytes(signed, guardedMessage, (b) => assertReduceIntent(b, intent));
}

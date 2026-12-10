// assertOnlyExpectedInstructions: the last check before the wallet is ever called. It parses the exact message bytes
// that will be signed (not the builder's objects), applies the structural allow-list (structural.ts), then checks every
// account and argument against the user's intent, deriving each PDA/ATA independently of the builder.
import { ASSOCIATED_TOKEN_PROGRAM_ID, EVENT_AUTHORITY, PERPS_PROGRAM_ID, SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID, WSOL_MINT } from "./constants.ts";
import { ataAddress, perpetualsPda, positionRequestPda, type PositionRef } from "./build.ts";
import { checkStructure, TxRejected, type StructuralSummary } from "./structural.ts";
import { parseMessage, parseTransaction, type WireMessage } from "./wire.ts";

export interface Intent {
  /** Connected wallet = position owner = fee payer. */
  wallet: string;
  /** Position as re-read from chain right before building. */
  position: PositionRef;
  /** The collateral custody's mint (SOL for longs, USDC/USDT for shorts). */
  inputMint: string;
  amount: bigint;
  /** Acceptable priceSlippage range (USD x1e6), inclusive. */
  slippage: { min: bigint; max: bigint };
}

export interface GuardResult extends StructuralSummary {
  positionRequest: string;
  positionRequestAta: string;
  fundingAccount: string;
  message: WireMessage;
}

const fail = (m: string): never => {
  throw new TxRejected(m);
};

/** `bytes` = a serialized VersionedTransaction (signatures + message) or a bare message. */
export function assertOnlyExpectedInstructions(bytes: Uint8Array, intent: Intent, opts: { isMessage?: boolean } = {}): GuardResult {
  let m: WireMessage;
  try {
    m = opts.isMessage ? parseMessage(bytes) : parseTransaction(bytes).message;
  } catch (e) {
    return fail(`cannot parse transaction (${(e as Error).message})`);
  }
  const s = checkStructure(m);
  const p = intent.position;
  if (p.owner !== intent.wallet) fail("connected wallet is not the position owner");
  if (s.feePayer !== intent.wallet) fail("fee payer is not the connected wallet");
  const expectSol = intent.inputMint === WSOL_MINT;
  if ((s.path === "sol") !== expectSol) fail("wSOL wrap present/absent does not match the collateral token");
  const prm = s.params;
  if (prm.side !== p.side) fail("side does not match the position");
  if (prm.collateralTokenDelta !== intent.amount) fail("amount does not match what you entered");
  if (prm.priceSlippage < intent.slippage.min || prm.priceSlippage > intent.slippage.max) fail("priceSlippage outside the allowed band around the mark");

  const funding = ataAddress(intent.inputMint, intent.wallet);
  const request = positionRequestPda(p.address, prm.counter);
  const requestAta = ataAddress(intent.inputMint, request);
  // [pubkey, writable, signer] in IDL order.
  const expected: [string, boolean, boolean][] = [
    [intent.wallet, true, true],
    [funding, true, false],
    [perpetualsPda(), false, false],
    [p.pool, false, false],
    [p.address, true, false],
    [request, true, false],
    [requestAta, true, false],
    [p.custody, false, false],
    [p.collateralCustody, false, false],
    [intent.inputMint, false, false],
    [PERPS_PROGRAM_ID, false, false],
    [TOKEN_PROGRAM_ID, false, false],
    [ASSOCIATED_TOKEN_PROGRAM_ID, false, false],
    [SYSTEM_PROGRAM_ID, false, false],
    [EVENT_AUTHORITY, false, false],
    [PERPS_PROGRAM_ID, false, false],
  ];
  const NAMES = ["owner", "fundingAccount", "perpetuals", "pool", "position", "positionRequest", "positionRequestAta", "custody", "collateralCustody", "inputMint", "referral", "tokenProgram", "associatedTokenProgram", "systemProgram", "eventAuthority", "program"];
  s.perpsIx.accounts.forEach((a, i) => {
    const [k, w, sg] = expected[i];
    if (a.pubkey !== k) fail(`account ${i} (${NAMES[i]}) is ${a.pubkey}, expected ${k}`);
    // Writable may be promoted when the same key is writable elsewhere (e.g. program ids never are); require at least.
    if (w && !a.isWritable) fail(`account ${i} (${NAMES[i]}) must be writable`);
    if (!w && a.isWritable && ![PERPS_PROGRAM_ID].includes(k)) fail(`account ${i} (${NAMES[i]}) must not be writable`);
    if (sg !== a.isSigner) fail(`account ${i} (${NAMES[i]}) signer flag mismatch`);
  });
  if (s.path === "sol") {
    const ata = m.instructions[2].accounts.map((a) => a.pubkey);
    const want = [intent.wallet, funding, intent.wallet, WSOL_MINT, SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID];
    if (ata.join() !== want.join()) fail("wSOL account creation does not target the owner's own wSOL account");
    if (m.instructions[4].accounts[0].pubkey !== funding) fail("SyncNative must target the owner's wSOL account");
  }
  // Every writable account in the whole message must be one we expect to change.
  const allowedWritable = new Set([intent.wallet, funding, p.address, request, requestAta]);
  m.staticKeys.forEach((k, i) => {
    const writable = i < m.numRequiredSignatures ? i < m.numRequiredSignatures - m.numReadonlySigned : i < m.staticKeys.length - m.numReadonlyUnsigned;
    if (writable && !allowedWritable.has(k)) fail(`unexpected writable account ${k}`);
  });
  return { ...s, positionRequest: request, positionRequestAta: requestAta, fundingAccount: funding, message: m };
}

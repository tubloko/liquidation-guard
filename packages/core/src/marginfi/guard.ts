// assertMarginfiIntent: the last check before the wallet is ever called for a marginfi action. It parses the exact
// message bytes that will be signed, applies the structural allow-list (./structural.ts), then checks every account
// of every instruction against the account and bank as freshly read and the user's intent, deriving the token
// account again.
import { SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID, WSOL_MINT } from "../tx/constants.ts";
import { TxRejected } from "../tx/structural.ts";
import { parseMessage, parseTransaction, type WireMessage } from "../tx/wire.ts";
import { verifySignedBytes } from "../tx/signed.ts";
import { isAsset, isLiability, type AccountRefs, type BankRefs } from "./accounts.ts";
import { ataFor, liquidityVaultPda, type MarginfiActionKind } from "./build.ts";
import { MARGINFI_MAIN_GROUP, TOKEN_2022_PROGRAM_ID } from "./constants.ts";
import { checkMarginfiStructure, type MarginfiSummary } from "./structural.ts";

export interface MarginfiIntent {
  /** Connected wallet = account authority = fee payer. */
  wallet: string;
  kind: MarginfiActionKind;
  /** Account as re-read from chain right before building. */
  account: AccountRefs;
  /** The bank repaid / deposited into, as re-read. */
  bank: BankRefs;
  /** The bank mint's owner program. */
  tokenProgram: string;
  /** Base units (with repayAll: the most the wallet allows; the program takes exactly what is owed). */
  amount: bigint;
  repayAll: boolean;
  /** SOL only: lamports wrapped (exact). */
  wrapLamports?: bigint;
}

export interface MarginfiGuardResult extends MarginfiSummary {
  message: WireMessage;
}

const fail = (m: string): never => {
  throw new TxRejected(m);
};

export function assertMarginfiIntent(bytes: Uint8Array, intent: MarginfiIntent, opts: { isMessage?: boolean } = {}): MarginfiGuardResult {
  let m: WireMessage;
  try {
    m = opts.isMessage ? parseMessage(bytes) : parseTransaction(bytes).message;
  } catch (e) {
    return fail(`cannot parse transaction (${(e as Error).message})`);
  }
  const s = checkMarginfiStructure(m);
  const a = intent.account, b = intent.bank;
  if (a.authority !== intent.wallet) fail("connected wallet is not the account authority");
  if (s.feePayer !== intent.wallet) fail("fee payer is not the connected wallet");
  if (s.action !== intent.kind) fail(`instruction is ${s.action}, expected ${intent.kind}`);
  if (a.group !== MARGINFI_MAIN_GROUP || b.group !== MARGINFI_MAIN_GROUP || s.group !== MARGINFI_MAIN_GROUP) fail("only marginfi's main group is supported");
  if (s.account !== a.address) fail("instruction targets another marginfi account");
  if (s.bank !== b.address) fail("instruction targets another bank");
  if (s.liquidityVault !== b.liquidityVault || b.liquidityVault !== liquidityVaultPda(b.address)) fail("tokens must go to the bank's own liquidity vault");
  if (s.tokenProgram !== intent.tokenProgram) fail("token program does not match the mint");
  if ((s.mint !== null) !== (intent.tokenProgram === TOKEN_2022_PROGRAM_ID) || (s.mint !== null && s.mint !== b.mint)) fail("Token-2022 mint account does not match");
  if (s.amount !== intent.amount) fail("amount does not match what you entered");
  if (s.repayAll !== intent.repayAll) fail("repay-all flag does not match what you chose");
  const bal = a.balances.find((x) => x.bank === b.address);
  if (intent.kind === "repay" && !(bal && isLiability(bal))) fail("the account has no debt in this bank");
  if (intent.kind === "deposit" && !(bal && isAsset(bal))) fail("the account holds no collateral in this bank");
  const isSol = b.mint === WSOL_MINT;
  if ((s.wrap !== null) !== isSol) fail("SOL wrap present/absent does not match the token");
  if (isSol && s.wrap!.lamports !== (intent.wrapLamports ?? intent.amount)) fail("wrapped lamports do not match");
  if (isSol && intent.tokenProgram !== TOKEN_PROGRAM_ID) fail("wSOL must use SPL Token");

  const source = ataFor(b.mint, intent.wallet, intent.tokenProgram);
  if (s.source !== source) fail("tokens must come from your own token account");
  // [pubkey, writable] per account, in IDL order.
  const expected: [string, boolean][] = [
    [MARGINFI_MAIN_GROUP, false], [a.address, true], [intent.wallet, false], [b.address, true], [source, true], [b.liquidityVault, true], [intent.tokenProgram, false],
    ...(intent.tokenProgram === TOKEN_2022_PROGRAM_ID ? [[b.mint, false] as [string, boolean]] : []),
  ];
  if (s.actionIx.accounts.length !== expected.length) fail(`${intent.kind}: ${s.actionIx.accounts.length} accounts, expected ${expected.length}`);
  s.actionIx.accounts.forEach((x, i) => {
    const [k, w] = expected[i];
    if (x.pubkey !== k) fail(`${intent.kind} account ${i} is ${x.pubkey}, expected ${k}`);
    if (w && !x.isWritable) fail(`${intent.kind} account ${i} must be writable`);
  });

  if (s.wrap) {
    const ata = m.instructions[2].accounts.map((x) => x.pubkey);
    if (ata.join() !== [intent.wallet, source, intent.wallet, WSOL_MINT, SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID].join()) fail("wSOL account creation does not target your own wSOL account");
  }
  return { ...s, message: m };
}

/** Checks the wallet's signed bytes against the guarded message and the same intent; returns what to broadcast. */
export function verifySignedMarginfi(signed: Uint8Array, guardedMessage: Uint8Array, intent: MarginfiIntent) {
  return verifySignedBytes(signed, guardedMessage, (b) => assertMarginfiIntent(b, intent));
}

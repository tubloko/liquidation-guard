// Structural allow-list for the marginfi repay / add-collateral transaction. Dependency-free: it runs in the browser
// guard AND in the /api/rpc Edge function before simulateTransaction / sendTransaction are forwarded, so the endpoint
// relays a marginfi transaction only in this one shape (main group only). It does not know the user's intent;
// ./guard.ts checks every account and the amount against the freshly read account and bank.
import { ASSOCIATED_TOKEN_PROGRAM_ID, COMPUTE_BUDGET_PROGRAM_ID, MAX_CU_PRICE_MICROLAMPORTS, SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID } from "../tx/constants.ts";
import { TxRejected } from "../tx/structural.ts";
import type { WireInstruction, WireMessage } from "../tx/wire.ts";
import { ACTION_ACCOUNTS, MARGINFI_MAIN_GROUP, MARGINFI_MAX_CU_LIMIT, MARGINFI_PROGRAM_ID, MDISC, TOKEN_2022_PROGRAM_ID } from "./constants.ts";

const fail = (m: string): never => {
  throw new TxRejected(m);
};
const u32 = (d: Uint8Array, o: number) => new DataView(d.buffer, d.byteOffset, d.byteLength).getUint32(o, true);
const u64 = (d: Uint8Array, o: number) => new DataView(d.buffer, d.byteOffset, d.byteLength).getBigUint64(o, true);
const is = (d: Uint8Array, disc: Uint8Array) => d.length >= 8 && disc.every((x, i) => d[i] === x);

export const MARGINFI_PROGRAMS = new Set([COMPUTE_BUDGET_PROGRAM_ID, SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID, MARGINFI_PROGRAM_ID]);

export type MIx =
  | { kind: "cuLimit"; units: number }
  | { kind: "cuPrice"; microLamports: bigint }
  | { kind: "ataCreateIdempotent" }
  | { kind: "systemTransfer"; lamports: bigint }
  | { kind: "syncNative" }
  | { kind: "closeAccount" }
  | { kind: "repay"; amount: bigint; repayAll: boolean }
  | { kind: "deposit"; amount: bigint };

/** Classifies one instruction or throws. Only the exact instruction types the marginfi builder emits are recognised. */
export function classifyMarginfi(ix: WireInstruction): MIx {
  const d = ix.data;
  switch (ix.programId) {
    case COMPUTE_BUDGET_PROGRAM_ID:
      if (d.length === 5 && d[0] === 2) return { kind: "cuLimit", units: u32(d, 1) };
      if (d.length === 9 && d[0] === 3) return { kind: "cuPrice", microLamports: u64(d, 1) };
      return fail("unexpected ComputeBudget instruction");
    case ASSOCIATED_TOKEN_PROGRAM_ID:
      if (d.length === 1 && d[0] === 1 && ix.accounts.length === 6) return { kind: "ataCreateIdempotent" };
      return fail("unexpected Associated Token instruction");
    case SYSTEM_PROGRAM_ID:
      if (d.length === 12 && u32(d, 0) === 2 && ix.accounts.length === 2) return { kind: "systemTransfer", lamports: u64(d, 4) };
      return fail("unexpected System instruction (only Transfer is allowed)");
    case TOKEN_PROGRAM_ID:
      if (d.length === 1 && d[0] === 17 && ix.accounts.length === 1) return { kind: "syncNative" };
      if (d.length === 1 && d[0] === 9 && ix.accounts.length === 3) return { kind: "closeAccount" };
      return fail("unexpected Token instruction (only SyncNative and CloseAccount are allowed)");
    case MARGINFI_PROGRAM_ID:
      // repay: Option<bool> repay_all must be Some (explicit); deposit: deposit_up_to_limit must be None.
      if (is(d, MDISC.repay) && d.length === 18 && d[16] === 1 && d[17] <= 1) return { kind: "repay", amount: u64(d, 8), repayAll: d[17] === 1 };
      if (is(d, MDISC.deposit) && d.length === 17 && d[16] === 0) return { kind: "deposit", amount: u64(d, 8) };
      return fail("marginfi instruction is not lending_account_repay or lending_account_deposit");
    default:
      return fail(`program not allowed: ${ix.programId}`);
  }
}

export interface MarginfiSummary {
  action: "repay" | "deposit";
  amount: bigint;
  repayAll: boolean;
  feePayer: string;
  account: string;
  group: string;
  bank: string;
  /** Token account the tokens leave from (the owner's). */
  source: string;
  liquidityVault: string;
  tokenProgram: string;
  /** Token-2022 only: the mint passed after the 7 accounts. */
  mint: string | null;
  wrap: { lamports: bigint } | null;
  cuLimit: number;
  cuPrice: bigint;
  actionIx: WireInstruction;
  actionIndex: number;
  kinds: MIx[];
}

/** Rules every marginfi action transaction must satisfy regardless of who built it. */
export function checkMarginfiStructure(m: WireMessage): MarginfiSummary {
  if (m.lookupTableCount !== 0) fail("address lookup tables are not allowed");
  if (m.numRequiredSignatures !== 1) fail("exactly one signer (the account authority) is required");
  if (m.numReadonlySigned !== 0) fail("fee payer must be writable");
  for (const ix of m.instructions) if (!MARGINFI_PROGRAMS.has(ix.programId)) fail(`program not allowed: ${ix.programId}`);
  const kinds = m.instructions.map(classifyMarginfi);
  const seq = kinds.map((k) => k.kind);
  const feePayer = m.staticKeys[0];
  // CU limit, CU price, [ataCreateIdempotent, systemTransfer, syncNative], repay|deposit, [closeAccount] (wrap and close
  // together or neither).
  let i = 0;
  const take = (k: MIx["kind"]) => (seq[i] === k ? (i++, true) : false);
  if (!take("cuLimit") || !take("cuPrice")) fail("compute budget instructions must come first");
  const wrapped = seq[i] === "ataCreateIdempotent";
  if (wrapped && !(take("ataCreateIdempotent") && take("systemTransfer") && take("syncNative"))) fail("unexpected SOL wrap sequence");
  const actionIndex = i;
  const action = seq[i] === "repay" || seq[i] === "deposit" ? (seq[i++] as "repay" | "deposit") : fail(`unexpected instruction sequence: ${seq.join(",")}`);
  if (wrapped && !take("closeAccount")) fail("the wSOL account must be closed at the end");
  if (i !== seq.length) fail(`unexpected instruction sequence: ${seq.join(",")}`);

  const cuLimit = (kinds[0] as { units: number }).units;
  const cuPrice = (kinds[1] as { microLamports: bigint }).microLamports;
  if (cuLimit > MARGINFI_MAX_CU_LIMIT) fail(`compute unit limit ${cuLimit} > ${MARGINFI_MAX_CU_LIMIT}`);
  if (cuPrice > MAX_CU_PRICE_MICROLAMPORTS) fail(`compute unit price ${cuPrice} > ${MAX_CU_PRICE_MICROLAMPORTS}`);

  const ax = m.instructions[actionIndex];
  const k = kinds[actionIndex] as { amount: bigint; repayAll?: boolean };
  const amount = k.amount;
  const repayAll = !!k.repayAll;
  if (amount === 0n) fail("amount must be > 0");
  // group 0, account 1, authority 2, bank 3, source 4, liquidity vault 5, token program 6 (+ mint 7 for Token-2022).
  const A = (n: number) => ax.accounts[n];
  const tokenProgram = A(6)?.pubkey;
  const t22 = tokenProgram === TOKEN_2022_PROGRAM_ID;
  if (tokenProgram !== TOKEN_PROGRAM_ID && !t22) fail("token program expected");
  if (ax.accounts.length !== ACTION_ACCOUNTS + (t22 ? 1 : 0)) fail(`${action}: unexpected accounts`);
  if (A(0).pubkey !== MARGINFI_MAIN_GROUP) fail("only marginfi's main group is supported");
  const owner = A(2);
  if (owner.pubkey !== feePayer || !owner.isSigner) fail("the account authority must be the fee payer and the only signer");
  const account = A(1).pubkey, bank = A(3).pubkey, source = A(4).pubkey, liquidityVault = A(5).pubkey;
  const mint = t22 ? A(7).pubkey : null;
  if (A(0).isWritable || A(6).isWritable || (t22 && A(7).isWritable)) fail("group, token program and mint must be read-only");
  if (new Set([account, bank, source, liquidityVault, feePayer]).size !== 5) fail("action accounts must be distinct");

  // Only the fee payer signs anything.
  for (const x of m.instructions) for (const a of x.accounts) if (a.isSigner && a.pubkey !== feePayer) fail("unexpected signer");

  let wrap: MarginfiSummary["wrap"] = null;
  if (wrapped) {
    const [ata, tr, sync] = [m.instructions[2], m.instructions[3], m.instructions[4]];
    const lamports = (kinds[3] as { lamports: bigint }).lamports;
    if (tokenProgram !== TOKEN_PROGRAM_ID) fail("wSOL must use SPL Token");
    if (ata.accounts[0].pubkey !== feePayer || ata.accounts[1].pubkey !== source || ata.accounts[2].pubkey !== feePayer) fail("wSOL account creation must target the owner's own source account");
    if (tr.accounts[0].pubkey !== feePayer || tr.accounts[1].pubkey !== source) fail("System transfer must go from the owner to the owner's wSOL account");
    if (sync.accounts[0].pubkey !== source) fail("SyncNative must target the owner's wSOL account");
    if (lamports < amount) fail("wrapped lamports below the amount");
    const close = m.instructions[m.instructions.length - 1];
    if (close.accounts[0].pubkey !== source || close.accounts[1].pubkey !== feePayer || close.accounts[2].pubkey !== feePayer) fail("CloseAccount must close the owner's wSOL account back to the owner");
    wrap = { lamports };
  }

  // Writable accounts: the fee payer and the four the action changes, nothing else.
  const allowedWritable = new Set([feePayer, account, bank, source, liquidityVault]);
  m.staticKeys.forEach((key, n) => {
    const writable = n < m.numRequiredSignatures ? n < m.numRequiredSignatures - m.numReadonlySigned : n < m.staticKeys.length - m.numReadonlyUnsigned;
    if (writable && !allowedWritable.has(key)) fail(`unexpected writable account ${key}`);
  });
  return { action, amount, repayAll, feePayer, account, group: A(0).pubkey, bank, source, liquidityVault, tokenProgram, mint, wrap, cuLimit, cuPrice, actionIx: ax, actionIndex, kinds };
}

/** True when the message calls the marginfi program (the /api/rpc check then applies the marginfi rules). */
export const isMarginfiMessage = (m: WireMessage) => m.instructions.some((ix) => ix.programId === MARGINFI_PROGRAM_ID);

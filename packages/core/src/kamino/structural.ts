// Structural allow-list for the Kamino repay / add-collateral transaction. Dependency-free: it runs in the browser
// guard AND in the /api/rpc Edge function before simulateTransaction / sendTransaction are forwarded, so the endpoint
// can relay only these two shapes (besides the Jupiter add-collateral request, src/tx/structural.ts). It does not know
// the user's intent; ./guard.ts checks every account and the amount against the fresh obligation.
import { ASSOCIATED_TOKEN_PROGRAM_ID, COMPUTE_BUDGET_PROGRAM_ID, MAX_CU_PRICE_MICROLAMPORTS, SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID } from "../tx/constants.ts";
import { TxRejected } from "../tx/structural.ts";
import type { WireInstruction, WireMessage } from "../tx/wire.ts";
import {
  DEPOSIT_V2_ACCOUNTS, FARMS_PROGRAM_ID, KAMINO_MAX_CU_LIMIT, KDISC, KLEND_PROGRAM_ID, MAX_OBLIGATION_RESERVES, REFRESH_RESERVE_ACCOUNTS, REPAY_V2_ACCOUNTS,
  SYSVAR_INSTRUCTIONS_ID, TOKEN_2022_PROGRAM_ID, U64_MAX,
} from "./constants.ts";

const fail = (m: string): never => {
  throw new TxRejected(m);
};
const u32 = (d: Uint8Array, o: number) => new DataView(d.buffer, d.byteOffset, d.byteLength).getUint32(o, true);
const u64 = (d: Uint8Array, o: number) => new DataView(d.buffer, d.byteOffset, d.byteLength).getBigUint64(o, true);
const is = (d: Uint8Array, disc: Uint8Array) => d.length >= 8 && disc.every((x, i) => d[i] === x);

export const KAMINO_PROGRAMS = new Set([COMPUTE_BUDGET_PROGRAM_ID, SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID, KLEND_PROGRAM_ID]);

export type KIx =
  | { kind: "cuLimit"; units: number }
  | { kind: "cuPrice"; microLamports: bigint }
  | { kind: "ataCreateIdempotent" }
  | { kind: "systemTransfer"; lamports: bigint }
  | { kind: "syncNative" }
  | { kind: "closeAccount" }
  | { kind: "refreshReserve" }
  | { kind: "refreshObligation" }
  | { kind: "repay"; amount: bigint }
  | { kind: "deposit"; amount: bigint };

/** Classifies one instruction or throws. Only the exact instruction types the Kamino builder emits are recognised. */
export function classifyKamino(ix: WireInstruction): KIx {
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
    case KLEND_PROGRAM_ID:
      if (is(d, KDISC.refreshReserve) && d.length === 8 && ix.accounts.length === REFRESH_RESERVE_ACCOUNTS) return { kind: "refreshReserve" };
      if (is(d, KDISC.refreshObligation) && d.length === 8 && ix.accounts.length >= 2 && ix.accounts.length <= 2 + MAX_OBLIGATION_RESERVES) return { kind: "refreshObligation" };
      if (is(d, KDISC.repayV2) && d.length === 16 && ix.accounts.length >= REPAY_V2_ACCOUNTS && ix.accounts.length <= REPAY_V2_ACCOUNTS + 8) return { kind: "repay", amount: u64(d, 8) };
      if (is(d, KDISC.depositV2) && d.length === 16 && ix.accounts.length === DEPOSIT_V2_ACCOUNTS) return { kind: "deposit", amount: u64(d, 8) };
      return fail("Kamino instruction is not refresh_reserve, refresh_obligation, repay (v2) or deposit (v2)");
    default:
      return fail(`program not allowed: ${ix.programId}`);
  }
}

export interface KaminoSummary {
  action: "repay" | "deposit";
  /** u64::MAX = repay the whole debt. */
  amount: bigint;
  feePayer: string;
  obligation: string;
  market: string;
  reserve: string;
  /** Token account the tokens leave from (the owner's). */
  source: string;
  wrap: { lamports: bigint } | null;
  /** A refresh after the action (the simulation then returns Kamino's own post-action values). */
  postRefresh: boolean;
  cuLimit: number;
  cuPrice: bigint;
  actionIx: WireInstruction;
  actionIndex: number;
  kinds: KIx[];
}

/** Rules every Kamino action transaction must satisfy regardless of who built it. */
export function checkKaminoStructure(m: WireMessage): KaminoSummary {
  if (m.lookupTableCount !== 0) fail("address lookup tables are not allowed");
  if (m.numRequiredSignatures !== 1) fail("exactly one signer (the obligation owner) is required");
  if (m.numReadonlySigned !== 0) fail("fee payer must be writable");
  for (const ix of m.instructions) if (!KAMINO_PROGRAMS.has(ix.programId)) fail(`program not allowed: ${ix.programId}`);
  const kinds = m.instructions.map(classifyKamino);
  const seq = kinds.map((k) => k.kind);
  const feePayer = m.staticKeys[0];
  // CU limit, CU price, [ataCreateIdempotent, systemTransfer, syncNative], refreshReserve{1,13}, refreshObligation,
  // repay|deposit, [refreshReserve{1,13}, refreshObligation], [closeAccount]  (wrap and close together or neither).
  let i = 0;
  const take = (k: KIx["kind"]) => (seq[i] === k ? (i++, true) : false);
  if (!take("cuLimit") || !take("cuPrice")) fail("compute budget instructions must come first");
  const wrapped = seq[i] === "ataCreateIdempotent";
  if (wrapped && !(take("ataCreateIdempotent") && take("systemTransfer") && take("syncNative"))) fail("unexpected SOL wrap sequence");
  const refreshes = () => {
    let n = 0;
    while (take("refreshReserve")) n++;
    if (n < 1 || n > MAX_OBLIGATION_RESERVES) fail("every reserve of the obligation must be refreshed before refresh_obligation");
    if (!take("refreshObligation")) fail("refresh_obligation must follow the reserve refreshes");
    return n;
  };
  const pre = refreshes();
  const actionIndex = i;
  const action = seq[i] === "repay" || seq[i] === "deposit" ? (seq[i++] as "repay" | "deposit") : fail(`unexpected instruction sequence: ${seq.join(",")}`);
  let postRefresh = false;
  if (seq[i] === "refreshReserve") {
    const post = refreshes();
    if (post !== pre) fail("the refreshes after the action must cover the same reserves");
    postRefresh = true;
  }
  if (wrapped && !take("closeAccount")) fail("the wSOL account must be closed at the end");
  if (i !== seq.length) fail(`unexpected instruction sequence: ${seq.join(",")}`);

  const cuLimit = (kinds[0] as { units: number }).units;
  const cuPrice = (kinds[1] as { microLamports: bigint }).microLamports;
  if (cuLimit > KAMINO_MAX_CU_LIMIT) fail(`compute unit limit ${cuLimit} > ${KAMINO_MAX_CU_LIMIT}`);
  if (cuPrice > MAX_CU_PRICE_MICROLAMPORTS) fail(`compute unit price ${cuPrice} > ${MAX_CU_PRICE_MICROLAMPORTS}`);

  const ax = m.instructions[actionIndex];
  const amount = (kinds[actionIndex] as { amount: bigint }).amount;
  if (amount === 0n) fail("amount must be > 0");
  if (action === "deposit" && amount === U64_MAX) fail("deposit amount u64::MAX is not allowed");
  const A = (n: number) => ax.accounts[n];
  // Repay V2: owner 0, obligation 1, market 2, reserve 3, mint 4, supply 5, source 6, token program 7, sysvar 8,
  // farm user state 9, farm state 10, market authority 11, farms program 12. Deposit V2: owner 0, obligation 1,
  // market 2, authority 3, reserve 4, mint 5, supply 6, cToken mint 7, cToken supply 8, source 9, placeholder 10,
  // cToken program 11, liquidity token program 12, sysvar 13, farm user state 14, farm state 15, farms program 16.
  const ix = action === "repay"
    ? { owner: 0, obligation: 1, market: 2, reserve: 3, source: 6, tokenProgram: 7, sysvar: 8, farmsProgram: 12 }
    : { owner: 0, obligation: 1, market: 2, reserve: 4, source: 9, tokenProgram: 12, sysvar: 13, farmsProgram: 16 };
  const owner = A(ix.owner);
  if (owner.pubkey !== feePayer || !owner.isSigner) fail("the obligation owner must be the fee payer and the only signer");
  if (A(ix.sysvar).pubkey !== SYSVAR_INSTRUCTIONS_ID) fail("instructions sysvar expected");
  if (A(ix.farmsProgram).pubkey !== FARMS_PROGRAM_ID) fail("farms program expected");
  if (![TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].includes(A(ix.tokenProgram).pubkey)) fail("token program expected");
  if (action === "deposit" && A(11).pubkey !== TOKEN_PROGRAM_ID) fail("cToken program must be SPL Token");
  if (action === "deposit" && A(10).pubkey !== KLEND_PROGRAM_ID) fail("deposit must not name a user cToken account");
  if (action === "deposit" && ax.accounts.length !== DEPOSIT_V2_ACCOUNTS) fail("deposit: unexpected accounts");
  const obligation = A(ix.obligation).pubkey;
  const market = A(ix.market).pubkey;
  const reserve = A(ix.reserve).pubkey;
  const source = A(ix.source).pubkey;

  // Every refresh names the same market and obligation, and the action's reserve is refreshed last before it.
  m.instructions.forEach((x, n) => {
    const k = kinds[n].kind;
    if (k === "refreshReserve" && x.accounts[1].pubkey !== market) fail("refresh_reserve of another market");
    if (k === "refreshObligation" && (x.accounts[0].pubkey !== market || x.accounts[1].pubkey !== obligation)) fail("refresh_obligation of another obligation");
  });
  if (m.instructions[actionIndex - 2].accounts[0].pubkey !== reserve) fail("the action's reserve must be refreshed right before refresh_obligation");

  // Only the fee payer signs anything.
  for (const x of m.instructions) for (const a of x.accounts) if (a.isSigner && a.pubkey !== feePayer) fail("unexpected signer");

  let wrap: KaminoSummary["wrap"] = null;
  if (wrapped) {
    const [ata, tr, sync] = [m.instructions[2], m.instructions[3], m.instructions[4]];
    const lamports = (kinds[3] as { lamports: bigint }).lamports;
    if (ata.accounts[0].pubkey !== feePayer || ata.accounts[1].pubkey !== source || ata.accounts[2].pubkey !== feePayer) fail("wSOL account creation must target the owner's own source account");
    if (tr.accounts[0].pubkey !== feePayer || tr.accounts[1].pubkey !== source) fail("System transfer must go from the owner to the owner's wSOL account");
    if (sync.accounts[0].pubkey !== source) fail("SyncNative must target the owner's wSOL account");
    if (amount !== U64_MAX && lamports < amount) fail("wrapped lamports below the amount");
    const close = m.instructions[m.instructions.length - 1];
    if (close.accounts[0].pubkey !== source || close.accounts[1].pubkey !== feePayer || close.accounts[2].pubkey !== feePayer) fail("CloseAccount must close the owner's wSOL account back to the owner");
    wrap = { lamports };
  }
  return { action, amount, feePayer, obligation, market, reserve, source, wrap, postRefresh, cuLimit, cuPrice, actionIx: ax, actionIndex, kinds };
}

/** True when the message calls the klend program (the /api/rpc check then applies the Kamino rules). */
export const isKaminoMessage = (m: WireMessage) => m.instructions.some((ix) => ix.programId === KLEND_PROGRAM_ID);

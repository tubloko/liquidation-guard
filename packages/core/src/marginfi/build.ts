// Builds the two marginfi transactions this app offers for an existing account of the main group, in the shape
// marginfi's own app sends them (docs/marginfi-actions.md): ComputeBudget limit + price, [SOL: create the owner's wSOL
// account (idempotent), transfer, SyncNative], ONE lending_account_repay / lending_account_deposit (7 accounts, + the
// mint for Token-2022), [SOL: close the wSOL account back to the owner]. Nothing else: a repay or a deposit needs no
// price or health accounts. pulseIx (the program's own health check) is used only by the read-only simulation script.
// Never signs. Written from the marginfi IDL 0.1.12 (interface only).
import { ComputeBudgetProgram, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID, SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID, WSOL_MINT } from "../tx/constants.ts";
import { MARGINFI_CU_LIMIT, MARGINFI_CU_LIMIT_SOL, MARGINFI_CU_PRICE_MICROLAMPORTS, MARGINFI_PROGRAM_ID, MDISC, TOKEN_2022_PROGRAM_ID } from "./constants.ts";
import type { AccountRefs, BankRefs } from "./accounts.ts";

const pk = (s: string) => new PublicKey(s);
const MFI = pk(MARGINFI_PROGRAM_ID);

export type MarginfiActionKind = "repay" | "deposit";

/** Associated token address of `owner` for `mint` under `tokenProgram` (SPL Token or Token-2022). */
export function ataFor(mint: string, owner: string, tokenProgram: string = TOKEN_PROGRAM_ID): string {
  return PublicKey.findProgramAddressSync([pk(owner).toBytes(), pk(tokenProgram).toBytes(), pk(mint).toBytes()], pk(ASSOCIATED_TOKEN_PROGRAM_ID))[0].toBase58();
}

/** The bank's liquidity vault PDA ["liquidity_vault", bank] (marginfi's derivation; the program checks has_one). */
export function liquidityVaultPda(bank: string): string {
  return PublicKey.findProgramAddressSync([new TextEncoder().encode("liquidity_vault"), pk(bank).toBytes()], MFI)[0].toBase58();
}

const u64le = (v: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, v, true);
  return b;
};
const meta = (k: string, w = false, s = false) => ({ pubkey: pk(k), isSigner: s, isWritable: w });

export interface ActionArgs {
  kind: MarginfiActionKind;
  owner: string;
  account: Pick<AccountRefs, "address" | "group">;
  bank: Pick<BankRefs, "address" | "mint" | "liquidityVault">;
  /** The mint's owner program (SPL Token or Token-2022). */
  tokenProgram: string;
  /** Token base units. With repayAll the program takes exactly what is owed and ignores this. */
  amount: bigint;
  /** Repay only: close the liability (repay_all = Some(true)); otherwise Some(false). */
  repayAll?: boolean;
}

/** Instruction data: discriminator, amount u64, then Option<bool>: repay -> Some(repay_all), deposit -> None. */
export function actionData(kind: MarginfiActionKind, amount: bigint, repayAll = false): Uint8Array {
  const d = new Uint8Array(kind === "repay" ? 18 : 17);
  d.set(kind === "repay" ? MDISC.repay : MDISC.deposit, 0);
  d.set(u64le(amount), 8);
  if (kind === "repay") (d[16] = 1, (d[17] = repayAll ? 1 : 0));
  return d;
}

export function actionIx(a: ActionArgs): TransactionInstruction {
  const source = ataFor(a.bank.mint, a.owner, a.tokenProgram);
  const keys = [
    meta(a.account.group),
    meta(a.account.address, true),
    meta(a.owner, false, true),
    meta(a.bank.address, true),
    meta(source, true),
    meta(a.bank.liquidityVault, true),
    meta(a.tokenProgram),
    // Token-2022: the program takes the mint as the first remaining account (transfer_checked).
    ...(a.tokenProgram === TOKEN_2022_PROGRAM_ID ? [meta(a.bank.mint)] : []),
  ];
  return new TransactionInstruction({ programId: MFI, keys, data: actionData(a.kind, a.amount, a.repayAll) as any });
}

/** pulse_health: the account (writable), the group, then the risk accounts of every balance (read-only). */
export function pulseIx(account: Pick<AccountRefs, "address" | "group">, health: string[]): TransactionInstruction {
  return new TransactionInstruction({
    programId: MFI,
    keys: [meta(account.address, true), meta(account.group), ...health.map((k) => meta(k))],
    data: MDISC.pulseHealth.slice() as any,
  });
}

export interface BuildArgs extends ActionArgs {
  /** SOL only: lamports wrapped into the owner's wSOL account before the action (>= amount; the rest comes back). */
  wrapLamports?: bigint;
  recentBlockhash: string;
  computeUnitLimit?: number;
  microLamportsPerCu?: number;
}

export function buildMarginfiActionTx(a: BuildArgs): { tx: VersionedTransaction; source: string; cuLimit: number } {
  if (a.amount <= 0n) throw new Error("amount must be > 0");
  if (a.kind === "deposit" && a.repayAll) throw new Error("repay_all is a repay option");
  const owner = pk(a.owner);
  const isSol = a.bank.mint === WSOL_MINT;
  if (isSol && a.tokenProgram !== TOKEN_PROGRAM_ID) throw new Error("wSOL must use SPL Token");
  const source = ataFor(a.bank.mint, a.owner, a.tokenProgram);
  const cuLimit = a.computeUnitLimit ?? (isSol ? MARGINFI_CU_LIMIT_SOL : MARGINFI_CU_LIMIT);
  const ixs: TransactionInstruction[] = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: cuLimit }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: a.microLamportsPerCu ?? MARGINFI_CU_PRICE_MICROLAMPORTS }),
  ];
  if (isSol) {
    const lamports = a.wrapLamports ?? a.amount;
    if (lamports < a.amount) throw new Error("wrapped lamports below the amount");
    ixs.push(
      new TransactionInstruction({
        programId: pk(ASSOCIATED_TOKEN_PROGRAM_ID),
        keys: [meta(a.owner, true, true), meta(source, true), meta(a.owner), meta(WSOL_MINT), meta(SYSTEM_PROGRAM_ID), meta(TOKEN_PROGRAM_ID)],
        data: Uint8Array.from([1]) as any,
      }),
      SystemProgram.transfer({ fromPubkey: owner, toPubkey: pk(source), lamports }),
      new TransactionInstruction({ programId: pk(TOKEN_PROGRAM_ID), keys: [meta(source, true)], data: Uint8Array.from([17]) as any }),
    );
  }
  ixs.push(actionIx(a));
  if (isSol)
    ixs.push(new TransactionInstruction({ programId: pk(TOKEN_PROGRAM_ID), keys: [meta(source, true), meta(a.owner, true), meta(a.owner, false, true)], data: Uint8Array.from([9]) as any }));
  const msg = new TransactionMessage({ payerKey: owner, recentBlockhash: a.recentBlockhash, instructions: ixs }).compileToV0Message();
  return { tx: new VersionedTransaction(msg), source, cuLimit };
}

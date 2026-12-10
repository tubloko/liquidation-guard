// Builds the two Kamino transactions this app offers for an existing obligation, in the order Kamino's own app sends
// them (docs/kamino-actions.md): ComputeBudget limit + price, [SOL: create the owner's wSOL account (idempotent),
// transfer, SyncNative], refresh_reserve for every reserve of the obligation (the action's reserve last),
// refresh_obligation, then ONE of repay_obligation_liquidity_v2 / deposit_reserve_liquidity_and_obligation_collateral_v2,
// [the same refreshes again, so a simulation returns the values Kamino's program computes after the action],
// [SOL: close the wSOL account back to the owner]. Never signs. Written from the klend IDL (interface only).
import { ComputeBudgetProgram, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID, SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID, WSOL_MINT } from "../tx/constants.ts";
import {
  FARMS_PROGRAM_ID, KAMINO_CU_BASE, KAMINO_CU_PER_REFRESH, KAMINO_CU_PRICE_MICROLAMPORTS, KAMINO_MAX_CU_LIMIT, KDISC, KLEND_PROGRAM_ID,
  SYSVAR_INSTRUCTIONS_ID, U64_MAX,
} from "./constants.ts";
import type { ObligationRefs, ReserveRefs } from "./accounts.ts";

const enc = new TextEncoder();
const pk = (s: string) => new PublicKey(s);
const KLEND = pk(KLEND_PROGRAM_ID);

export type KaminoActionKind = "repay" | "deposit";

/** Associated token address of `owner` for `mint` under `tokenProgram` (SPL Token or Token-2022). */
export function ataFor(mint: string, owner: string, tokenProgram: string = TOKEN_PROGRAM_ID): string {
  return PublicKey.findProgramAddressSync([pk(owner).toBytes(), pk(tokenProgram).toBytes(), pk(mint).toBytes()], pk(ASSOCIATED_TOKEN_PROGRAM_ID))[0].toBase58();
}

/** klend lending market authority PDA ["lma", market]. */
export function marketAuthority(market: string): string {
  return PublicKey.findProgramAddressSync([enc.encode("lma"), pk(market).toBytes()], KLEND)[0].toBase58();
}

/** Farms user state of an obligation in a reserve farm: PDA ["user", farm, obligation] of the farms program. */
export function obligationFarmState(farm: string, obligation: string): string {
  return PublicKey.findProgramAddressSync([enc.encode("user"), pk(farm).toBytes(), pk(obligation).toBytes()], pk(FARMS_PROGRAM_ID))[0].toBase58();
}

/** The farm an action touches: the debt farm for a repay, the collateral farm for a deposit (null = none). */
export const actionFarm = (kind: KaminoActionKind, r: Pick<ReserveRefs, "farmCollateral" | "farmDebt">) => (kind === "repay" ? r.farmDebt : r.farmCollateral);

const u64le = (v: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, v, true);
  return b;
};
const meta = (k: string, w = false, s = false) => ({ pubkey: pk(k), isSigner: s, isWritable: w });
/** Anchor optional account set to None = the program id. */
const opt = (k: string | null) => meta(k ?? KLEND_PROGRAM_ID);

export function refreshReserveIx(r: ReserveRefs): TransactionInstruction {
  return new TransactionInstruction({
    programId: KLEND,
    keys: [meta(r.address, true), meta(r.market), opt(r.pyth), opt(r.switchboardPrice), opt(r.switchboardTwap), opt(r.scope)],
    data: KDISC.refreshReserve.slice() as any,
  });
}

/** refresh_obligation: market, obligation, then every deposit reserve and every borrow reserve in slot order. */
export function refreshObligationIx(o: Pick<ObligationRefs, "address" | "market" | "deposits" | "borrows">, skipBorrow?: string): TransactionInstruction {
  const rest = [...o.deposits.map((d) => d.reserve), ...o.borrows.filter((b) => b.reserve !== skipBorrow).map((b) => b.reserve)];
  return new TransactionInstruction({
    programId: KLEND,
    keys: [meta(o.market), meta(o.address, true), ...rest.map((r) => meta(r, true))],
    data: KDISC.refreshObligation.slice() as any,
  });
}

export interface ActionArgs {
  kind: KaminoActionKind;
  owner: string;
  obligation: ObligationRefs;
  reserve: ReserveRefs;
  /** Token base units; U64_MAX = repay the whole debt. */
  amount: bigint;
}

export function actionIx(a: ActionArgs): TransactionInstruction {
  const { obligation: o, reserve: r } = a;
  const source = ataFor(r.mint, a.owner, r.tokenProgram);
  const farm = actionFarm(a.kind, r);
  const farmKeys = [farm ? meta(obligationFarmState(farm, o.address), true) : opt(null), farm ? meta(farm, true) : opt(null)];
  const data = new Uint8Array(16) as any;
  data.set(a.kind === "repay" ? KDISC.repayV2 : KDISC.depositV2, 0);
  data.set(u64le(a.amount), 8);
  if (a.kind === "repay") {
    const keys = [
      meta(a.owner, false, true),
      meta(o.address, true),
      meta(o.market),
      meta(r.address, true),
      meta(r.mint),
      meta(r.supplyVault, true),
      meta(source, true),
      meta(r.tokenProgram),
      meta(SYSVAR_INSTRUCTIONS_ID),
      ...farmKeys,
      meta(marketAuthority(o.market)),
      meta(FARMS_PROGRAM_ID),
      // In an elevation group klend re-checks the group's deposit limits: the deposit reserves follow, writable.
      ...(o.elevationGroup ? o.deposits.map((d) => meta(d.reserve, true)) : []),
    ];
    return new TransactionInstruction({ programId: KLEND, keys, data });
  }
  const keys = [
    meta(a.owner, true, true),
    meta(o.address, true),
    meta(o.market),
    meta(marketAuthority(o.market)),
    meta(r.address, true),
    meta(r.mint),
    meta(r.supplyVault, true),
    meta(r.collateralMint, true),
    meta(r.collateralSupplyVault, true),
    meta(source, true),
    opt(null), // placeholderUserDestinationCollateral: None
    meta(TOKEN_PROGRAM_ID), // cTokens are always SPL Token
    meta(r.tokenProgram),
    meta(SYSVAR_INSTRUCTIONS_ID),
    ...farmKeys,
    meta(FARMS_PROGRAM_ID),
  ];
  return new TransactionInstruction({ programId: KLEND, keys, data });
}

export interface BuildArgs extends ActionArgs {
  /** Every reserve of the obligation (deposits and borrows), freshly read. */
  reserves: Map<string, ReserveRefs>;
  /** SOL only: lamports wrapped into the owner's wSOL account before the action (>= amount; the rest comes back). */
  wrapLamports?: bigint;
  recentBlockhash: string;
  /** Refresh again after the action (default true): the simulation then returns Kamino's own post-action values. */
  postRefresh?: boolean;
  computeUnitLimit?: number;
  microLamportsPerCu?: number;
}

/** Reserves to refresh before the action: every obligation reserve once, the action's reserve last. */
export function refreshOrder(o: Pick<ObligationRefs, "deposits" | "borrows">, actionReserve: string): string[] {
  const all = [...new Set([...o.deposits.map((d) => d.reserve), ...o.borrows.map((b) => b.reserve)])];
  return [...all.filter((r) => r !== actionReserve), actionReserve];
}

export const cuLimitFor = (refreshes: number) => Math.min(KAMINO_MAX_CU_LIMIT, KAMINO_CU_BASE + KAMINO_CU_PER_REFRESH * refreshes);

export function buildKaminoActionTx(a: BuildArgs): { tx: VersionedTransaction; source: string; postRefresh: boolean; cuLimit: number } {
  if (a.amount <= 0n) throw new Error("amount must be > 0");
  const o = a.obligation;
  if (a.kind === "repay" && !o.borrows.some((b) => b.reserve === a.reserve.address)) throw new Error("the obligation has no debt in this reserve");
  if (a.kind === "deposit" && !o.deposits.some((d) => d.reserve === a.reserve.address)) throw new Error("the obligation has no deposit in this reserve");
  const order = refreshOrder(o, a.reserve.address);
  const R = (k: string) => {
    const r = k === a.reserve.address ? a.reserve : a.reserves.get(k);
    if (!r) throw new Error("reserve not read");
    return r;
  };
  const owner = pk(a.owner);
  const isSol = a.reserve.mint === WSOL_MINT;
  const source = ataFor(a.reserve.mint, a.owner, a.reserve.tokenProgram);
  const limitFor = (post: boolean) => a.computeUnitLimit ?? cuLimitFor(order.length + 1 + (post ? order.length + 1 : 0));
  const build = (post: boolean) => {
    const ixs: TransactionInstruction[] = [
      ComputeBudgetProgram.setComputeUnitLimit({ units: limitFor(post) }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: a.microLamportsPerCu ?? KAMINO_CU_PRICE_MICROLAMPORTS }),
    ];
    if (isSol) {
      const lamports = a.wrapLamports ?? a.amount;
      if (a.amount !== U64_MAX && lamports < a.amount) throw new Error("wrapped lamports below the amount");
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
    for (const k of order) ixs.push(refreshReserveIx(R(k)));
    ixs.push(refreshObligationIx(o));
    ixs.push(actionIx(a));
    if (post) {
      // A full repay removes the borrow from the obligation: the second refresh must not list it.
      const gone = a.kind === "repay" && a.amount === U64_MAX ? a.reserve.address : undefined;
      for (const k of order) ixs.push(refreshReserveIx(R(k)));
      ixs.push(refreshObligationIx(o, gone));
    }
    if (isSol)
      ixs.push(new TransactionInstruction({ programId: pk(TOKEN_PROGRAM_ID), keys: [meta(source, true), meta(a.owner, true), meta(a.owner, false, true)], data: Uint8Array.from([9]) as any }));
    const msg = new TransactionMessage({ payerKey: owner, recentBlockhash: a.recentBlockhash, instructions: ixs }).compileToV0Message();
    return new VersionedTransaction(msg);
  };
  const wantPost = a.postRefresh ?? true;
  if (wantPost) {
    try {
      const tx = build(true);
      if (tx.serialize().length <= 1232) return { tx, source, postRefresh: true, cuLimit: limitFor(true) };
    } catch (e) {
      if (!/too large|encoding overruns|RangeError/i.test(String((e as Error).message))) throw e;
    }
  }
  const tx = build(false);
  if (tx.serialize().length > 1232) throw new Error("transaction too large for this obligation without lookup tables");
  return { tx, source, postRefresh: false, cuLimit: limitFor(false) };
}

"use client";
// marginfi: repay part of a debt or add collateral, from the wallet. The shared sheet (./LendingActionSheet.tsx) with
// the marginfi adapter: fresh read, prediction, build + guard + simulate (the simulation returns the account as the
// program leaves it; its balances are valued with the row's rule), signed-bytes check and tracking from lib/marginfi/*.
// Main group only. Loaded only when opened (next/dynamic in the cockpit).
import { useMemo } from "react";
import LendingActionSheet, { type SheetProps } from "./LendingActionSheet";
import { MARGINFI_PROGRAM_ID } from "@kroklabs/core/marginfi/constants";
import { debtBaseUnits, readAccount, type FreshAccount } from "@kroklabs/core/marginfi/read";
import {
  clearMPending, loadMPending, predict, prepareMarginfiAction, readBalances, rpcGmo, saveMPending, unsupported, verifySignedMarginfi, watchMarginfi,
  REPAY_ALL_MARGIN_BPS, type MPending, type MPrepared,
} from "@/lib/marginfi/flow";
import type { ActionPrepared, LendingActionAdapter } from "@/lib/lending/action";
import type { LendingRow } from "@/lib/lending/rows";

type MP = ActionPrepared & { raw: MPrepared };

/** The row's token names (they know more symbols than the bank alone): applied to the fresh legs by mint. */
function named(f: FreshAccount, row: Pick<LendingRow, "collateral" | "debt">): FreshAccount {
  const sym = new Map([...row.collateral, ...row.debt].map((l) => [l.mint, l.symbol]));
  const re = <T extends { mint: string; symbol: string }>(ls: T[]) => ls.map((l) => (sym.has(l.mint) ? { ...l, symbol: sym.get(l.mint)! } : l));
  return { ...f, state: { ...f.state, collateral: re(f.state.collateral), debt: re(f.state.debt) } };
}

export function marginfiAdapter(row: Pick<LendingRow, "account" | "owner" | "collateral" | "debt">): LendingActionAdapter<FreshAccount, MP, MPending> {
  const { account, owner } = row;
  const wrap = (p: MPrepared): MP => ({ ...p, raw: p, isAll: p.intent.repayAll, kind: p.intent.kind, amount: p.intent.amount });
  return {
    protocol: "marginfi",
    position: account,
    noun: "account",
    testId: "marginfi-sheet",
    read: async () => named(await readAccount(account, rpcGmo()), row),
    tokenOf: (f, key) => {
      const b = f.banks.get(key);
      const m = b ? f.mints.get(b.mint) : undefined;
      return b && m ? { mint: b.mint, tokenProgram: m.tokenProgram } : null;
    },
    readBalances: (o, mint, program) => readBalances(o, mint, program),
    predict,
    debtUnits: debtBaseUnits,
    repayAllMarginBps: REPAY_ALL_MARGIN_BPS,
    unsupported,
    prepare: async ({ kind, key, amount, signal }) => {
      const r = await prepareMarginfiAction({ account, wallet: owner, kind, bank: key, amount, signal });
      return { fresh: named(r.fresh, row), prepared: wrap(r.prepared) };
    },
    verifySigned: (signed, p) => verifySignedMarginfi(signed, p.raw.guard.message.bytes, p.raw.intent),
    pendingFor: (p, signature, label) => ({ v: 1, account, owner, signature, lastValidBlockHeight: p.lastValidBlockHeight, label, createdAt: Date.now() }),
    loadPending: () => loadMPending(account),
    savePending: saveMPending,
    clearPending: () => clearMPending(account),
    watch: watchMarginfi,
    review: {
      program: "marginfi v2",
      programId: MARGINFI_PROGRAM_ID,
      instruction: (p) => (p.kind === "deposit" ? "lending_account_deposit" : p.isAll ? "lending_account_repay (repay all)" : "lending_account_repay"),
      fee: (p) => (p.kind === "repay" ? "none (the debt includes interest accrued so far)" : "none"),
      simLabel: "simulated balances",
    },
  };
}

export default function MarginfiActionSheet(props: SheetProps) {
  const { row } = props;
  const ad = useMemo(() => marginfiAdapter(row), [row.account, row.owner]); // eslint-disable-line react-hooks/exhaustive-deps
  return <LendingActionSheet {...props} adapter={ad} />;
}

"use client";
// Kamino: repay part of a debt or add collateral, from the wallet. The shared sheet (./LendingActionSheet.tsx) with the
// Kamino adapter: fresh read, prediction, build + guard + simulate (Kamino's program computes the new buffer in the
// simulation), signed-bytes check and tracking from lib/kamino/*. Loaded only when opened (next/dynamic in the cockpit).
import { useMemo } from "react";
import LendingActionSheet, { type SheetProps } from "./LendingActionSheet";
import { KLEND_PROGRAM_ID, U64_MAX } from "@kroklabs/core/kamino/constants";
import { debtBaseUnits, readObligation, type FreshObligation } from "@kroklabs/core/kamino/read";
import {
  clearKPending, loadKPending, predict, prepareKaminoAction, readBalances, rpcGma, saveKPending, verifySignedKamino, watchKamino, REPAY_ALL_MARGIN_BPS,
  type KPending, type KPrepared,
} from "@/lib/kamino/flow";
import type { ActionPrepared, LendingActionAdapter } from "@/lib/lending/action";

type KP = ActionPrepared & { raw: KPrepared };

export function kaminoAdapter(obligation: string, owner: string): LendingActionAdapter<FreshObligation, KP, KPending> {
  const wrap = (p: KPrepared): KP => ({
    ...p,
    raw: p,
    isAll: p.intent.amount === U64_MAX,
    kind: p.intent.kind,
    amount: p.intent.amount,
    sim: { ...p.sim, simBuffer: p.sim.kaminoBuffer },
  });
  return {
    protocol: "Kamino",
    position: obligation,
    noun: "obligation",
    testId: "kamino-sheet",
    read: () => readObligation(obligation, rpcGma()),
    tokenOf: (f, key) => {
      const r = f.reserves.get(key);
      return r ? { mint: r.mint, tokenProgram: r.tokenProgram } : null;
    },
    readBalances: (o, mint, program) => readBalances(o, mint, program),
    predict: (f, kind, key, amount) => predict(f, kind, key, amount === "all" ? U64_MAX : amount),
    debtUnits: debtBaseUnits,
    repayAllMarginBps: REPAY_ALL_MARGIN_BPS,
    prepare: async ({ kind, key, amount, signal }) => {
      const r = await prepareKaminoAction({ obligation, wallet: owner, kind, reserve: key, amount, signal });
      return { fresh: r.fresh, prepared: wrap(r.prepared) };
    },
    verifySigned: (signed, p) => verifySignedKamino(signed, p.raw.guard.message.bytes, p.raw.intent),
    pendingFor: (p, signature, label) => ({ v: 1, obligation, owner, signature, lastValidBlockHeight: p.lastValidBlockHeight, label, createdAt: Date.now() }),
    loadPending: () => loadKPending(obligation),
    savePending: saveKPending,
    clearPending: () => clearKPending(obligation),
    watch: watchKamino,
    review: {
      program: "Kamino Lend",
      programId: KLEND_PROGRAM_ID,
      instruction: (p) => `${p.raw.guard.action === "repay" ? "repay_obligation_liquidity_v2" : "deposit_reserve_liquidity_and_obligation_collateral_v2"} + price refreshes`,
      fee: (p) => (p.kind === "repay" ? "none (the debt includes interest accrued so far)" : "none"),
      simLabel: "Kamino, simulated",
    },
  };
}

export default function KaminoActionSheet(props: SheetProps) {
  const ad = useMemo(() => kaminoAdapter(props.row.account, props.row.owner), [props.row.account, props.row.owner]);
  return <LendingActionSheet {...props} adapter={ad} />;
}

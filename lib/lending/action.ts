// What the shared "repay or add collateral" sheet (components/collateral/LendingActionSheet.tsx) needs from a lending
// protocol: a fresh read in the common leg model (packages/core/src/kamino/math.ts), the prediction, and the protocol's own
// prepare (build -> guard -> simulate), signed-bytes check, pending record and status watch. Kamino and marginfi each
// implement it next to their sheet wrapper; the safety logic stays in lib/kamino/* and lib/marginfi/*.
import type { VersionedTransaction } from "@solana/web3.js";
import type { WireMessage } from "@kroklabs/core/tx/wire";
import type { KMetrics, KState } from "@kroklabs/core/kamino/math";

export type ActionKind = "repay" | "deposit";

export interface ActionFresh {
  state: KState;
}

export interface ActionBalances {
  lamports: bigint;
  spendable: bigint;
}

export interface ActionPrepared {
  tx: VersionedTransaction;
  base64: string;
  preparedAt: number;
  lastValidBlockHeight: number;
  before: KMetrics;
  predicted: KMetrics;
  /** The whole debt is repaid (the protocol's own "repay all"). */
  isAll: boolean;
  kind: ActionKind;
  /** Base units entered (display; meaningless when isAll). */
  amount: bigint;
  guard: { message: WireMessage; kinds: { kind: string }[]; cuLimit: number; wrap: { lamports: bigint } | null };
  sim: {
    ok: boolean;
    unitsConsumed: number | null;
    logs: string[];
    error: string | null;
    feeLamports: bigint;
    /** The buffer after the action as the simulation shows it (see the adapter's simLabel), when available. */
    simBuffer: number | null;
    debtCleared: boolean;
  };
}

export interface ActionPending {
  signature: string;
  lastValidBlockHeight: number;
  label: string;
  createdAt: number;
}

export type ActionStatus =
  | { k: "sending" }
  | { k: "submitted" }
  | { k: "refused-checking"; error: string }
  | { k: "unknown"; reason: string }
  | { k: "confirmed" }
  | { k: "failed"; error: string }
  | { k: "expired"; refused?: string };

export const isActionTerminal = (s: ActionStatus) => s.k === "confirmed" || s.k === "failed" || s.k === "expired";

export interface LendingActionAdapter<F extends ActionFresh = ActionFresh, P extends ActionPrepared = ActionPrepared, R extends ActionPending = ActionPending> {
  /** "Kamino" / "marginfi" (title, review). */
  protocol: string;
  /** The position account (obligation / marginfi account). */
  position: string;
  /** "obligation" / "account" (sentences). */
  noun: string;
  testId: string;
  read(): Promise<F>;
  /** Mint and token program of a leg (key = WeightedLeg.reserve), for the wallet balance. */
  tokenOf(f: F, key: string): { mint: string; tokenProgram: string } | null;
  readBalances(owner: string, mint: string, tokenProgram: string): Promise<ActionBalances>;
  predict(f: F, kind: ActionKind, key: string, amount: bigint | "all"): KMetrics;
  /** The exact debt of a debt leg, base units. */
  debtUnits(f: F, key: string): bigint;
  /** "Repay all" is offered when the wallet holds the debt plus this margin. */
  repayAllMarginBps: bigint;
  /** Why a leg cannot be acted on here (shown instead of the amount), or null. */
  unsupported?(f: F, kind: ActionKind, key: string): string | null;
  prepare(a: { kind: ActionKind; key: string; amount: bigint | "all"; signal: AbortSignal }): Promise<{ fresh: F; prepared: P }>;
  /** Signed bytes -> what to broadcast (throws when they differ from the guarded message or fail the guard). */
  verifySigned(signed: Uint8Array, p: P): { signature: string; base64: string };
  pendingFor(p: P, signature: string, label: string): R;
  loadPending(): R | null;
  savePending(r: R): boolean;
  clearPending(): void;
  watch(a: { rec: R; base64?: string; onState: (s: ActionStatus) => void; signal: AbortSignal }): Promise<ActionStatus>;
  review: {
    /** "Kamino Lend". */
    program: string;
    programId: string;
    instruction(p: P): string;
    /** The protocol's own fee for this action. */
    fee(p: P): string;
    /** How the simulated buffer was obtained, e.g. "Kamino, simulated". */
    simLabel: string;
  };
}

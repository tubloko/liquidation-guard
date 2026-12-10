// What happened to a signed add-collateral or reduce request, derived only from chain data read at "confirmed" or
// "finalized" commitment. Pure (no I/O): the watcher in flow.ts collects Facts, classify() names the state.
//
//   sending ──► submitted ──► pending-keeper ──► filled
//      │            │               └──────────► closed-unfilled
//      │            ├──► failed            (landed with an error: nothing moved but the fee)
//      │            └──► expired           (finalized block height passed lastValidBlockHeight, signature never seen)
//      └──► refused-checking ──► expired   (the RPC refused it at preflight; we still wait for expiry to be sure)
//   any non-terminal state ──► unknown     (status reads fail: keep checking, never offer a retry)
//
// Nothing here claims "escrow", "returned" or "done" without the matching on-chain observation.

export type SigObs =
  | { found: false }
  | { found: true; err: unknown; status: "processed" | "confirmed" | "finalized"; slot: number };

export interface AccountObs {
  /** Context slot of the read (requested with minContextSlot = the transaction's slot). */
  contextSlot: number;
  /** The tracked position field (x1e6): collateralUsd for an add, sizeUsd for a reduce; null when the account no longer exists. */
  value: bigint | null;
  requestExists: boolean;
}

export type SendResult = "pending" | "accepted" | "no-answer" | { refused: string };

export interface Facts {
  send: SendResult;
  /** Latest successful signature status read; undefined = none yet. */
  sig?: SigObs;
  /** Latest finalized block height read; undefined = none yet. */
  finalizedHeight?: number;
  lastValidBlockHeight: number;
  /** Latest account read at or after the transaction's slot. */
  acct?: AccountObs;
  /** The request account was observed to exist at least once. */
  requestSeen: boolean;
  /** Consecutive reads (at or after the tx slot) that found no request account. */
  requestGoneReads: number;
  /** The tracked field before signing (x1e6). */
  before: bigint;
  /** "up": filled when the field rose (add collateral); "down": filled when it fell (reduce size). */
  direction: "up" | "down";
  /** A whole-position close: filled only when the size is 0. */
  toZero?: boolean;
  /** The most recent poll could not read the chain. */
  readFailed: boolean;
}

export type PostSignState =
  | { k: "sending" }
  | { k: "submitted" }
  | { k: "refused-checking"; error: string }
  | { k: "unknown"; reason: string }
  | { k: "pending-keeper" }
  | { k: "expired"; refused?: string }
  | { k: "failed"; error: string }
  | { k: "filled"; before: number; after: number }
  | { k: "closed-unfilled" };

export const TERMINAL = new Set<PostSignState["k"]>(["expired", "failed", "filled", "closed-unfilled"]);
export const isTerminal = (s: PostSignState) => TERMINAL.has(s.k);

const errText = (e: unknown) => (typeof e === "string" ? e : JSON.stringify(e)?.slice(0, 200) ?? "error");

export function initialFacts(lastValidBlockHeight: number, before: bigint, send: SendResult = "pending", direction: Facts["direction"] = "up", toZero = false): Facts {
  return { send, lastValidBlockHeight, before, direction, toZero, requestSeen: false, requestGoneReads: 0, readFailed: false };
}

/** Folds one account read into the facts (only reads at or after the transaction's slot count). */
export function withAccountRead(f: Facts, a: AccountObs): Facts {
  const sig = f.sig;
  if (!sig || !sig.found || a.contextSlot < sig.slot) return f;
  return {
    ...f,
    acct: a,
    requestSeen: f.requestSeen || a.requestExists,
    requestGoneReads: a.requestExists ? 0 : f.requestGoneReads + 1,
  };
}

export function classify(f: Facts): PostSignState {
  const s = f.sig;
  if (s?.found && s.err) return { k: "failed", error: errText(s.err) };
  if (s?.found && (s.status === "confirmed" || s.status === "finalized")) {
    const a = f.acct;
    if (a && a.contextSlot >= s.slot) {
      // A whole-position close is filled at size 0 only; a partial reduce that finds size 0 did not do that itself.
      if (f.toZero) {
        if (a.value === 0n) return { k: "filled", before: Number(f.before) / 1e6, after: 0 };
        if (a.value !== null && a.value < f.before) return { k: "unknown", reason: "the position is smaller but still open; check the transaction on the explorer" };
      } else if (f.direction === "down" && a.value === 0n)
        return { k: "unknown", reason: "the position is now closed (liquidated or closed elsewhere); check the transaction on the explorer" };
      if (!f.toZero && a.value !== null && (f.direction === "up" ? a.value > f.before : a.value < f.before))
        return { k: "filled", before: Number(f.before) / 1e6, after: Number(a.value) / 1e6 };
      // A missing request right after confirmation could be a lagging node: require having seen it, or two reads.
      if (!a.requestExists && a.value !== null && (f.requestSeen || f.requestGoneReads >= 2)) return { k: "closed-unfilled" };
      if (!a.requestExists && a.value === null) return { k: "unknown", reason: "the position account no longer exists; check the transaction on the explorer" };
    }
    // Confirmed without an error: the request waits for the keeper (an add's deposit sits in the request account).
    return { k: "pending-keeper" };
  }
  const expired = f.finalizedHeight !== undefined && f.finalizedHeight > f.lastValidBlockHeight;
  if (expired && s && !s.found) return typeof f.send === "object" ? { k: "expired", refused: f.send.refused } : { k: "expired" };
  if (typeof f.send === "object") return { k: "refused-checking", error: f.send.refused };
  if (f.readFailed && !s?.found) return { k: "unknown", reason: "cannot read the transaction status from the RPC right now" };
  if (f.send === "pending" && !s?.found) return { k: "sending" };
  return { k: "submitted" };
}

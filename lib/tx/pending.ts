// Per-position record of a signed add-collateral request whose outcome is not known yet, kept in this browser
// (localStorage) so a reload, a closed sheet or a second tab cannot start a second deposit for the same position
// while the first one may still land. Written right after the signed bytes are verified and BEFORE broadcasting;
// removed only when the watcher reaches a terminal state (filled / closed-unfilled / failed / expired) or the user
// explicitly forgets it after checking the explorer.
import type { PostSignState } from "./status";

export interface PendingRequest {
  v: 1;
  position: string;
  owner: string;
  signature: string;
  positionRequest: string;
  positionRequestAta: string;
  lastValidBlockHeight: number;
  /** Position collateralUsd (x1e6) from the fresh read before signing, as a decimal string. */
  collateralBefore: string;
  /** Human amount, e.g. "12.5 USDC". */
  amount: string;
  createdAt: number;
  /** Last state the watcher saw (display only). */
  last?: PostSignState["k"];
}

export interface KV {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}

export const pendingKey = (position: string) => `lg:pending-add:v1:${position}`;

const browser = (): KV | null => {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
};

export function loadPending(position: string, kv: KV | null = browser()): PendingRequest | null {
  if (!kv) return null;
  try {
    const raw = kv.getItem(pendingKey(position));
    if (!raw) return null;
    const r = JSON.parse(raw) as PendingRequest;
    if (r?.v !== 1 || r.position !== position || typeof r.signature !== "string" || typeof r.lastValidBlockHeight !== "number") return null;
    return r;
  } catch {
    return null;
  }
}

/** Returns false when the record could not be stored (private mode, quota): the caller must not proceed silently. */
export function savePending(r: PendingRequest, kv: KV | null = browser()): boolean {
  if (!kv) return false;
  try {
    kv.setItem(pendingKey(r.position), JSON.stringify(r));
    return true;
  } catch {
    return false;
  }
}

export function clearPending(position: string, kv: KV | null = browser()): void {
  try {
    kv?.removeItem(pendingKey(position));
  } catch {}
}

/** Idempotency gate: a new deposit for `position` may be built only when no earlier request is unresolved. */
export function blockingRequest(position: string, kv: KV | null = browser()): PendingRequest | null {
  return loadPending(position, kv);
}

/** "Forget" is offered only after this long, and only with an explicit warning. */
export const FORGET_AFTER_MS = 10 * 60_000;

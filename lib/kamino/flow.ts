// Kamino repay / add-collateral flow (browser): fresh read, wallet balances, build -> guard -> simulate, and tracking
// after the user signs in their own wallet. Nothing here signs; the only signature request is wallet.signTransaction in
// the sheet, and only for bytes that passed assertKaminoIntent and a successful simulation. The signed bytes are then
// checked again (byte-identical message + guard) and broadcast through the same path as the Jupiter request.
import type { VersionedTransaction } from "@solana/web3.js";
import { b64ToBytes } from "../jupiter/bytes";
import { getMultipleAccounts, rpc, type RpcOptions } from "../rpc/client";
import { describeSimError, formatUnits, rpcReader, sendOutcome, sendSigned } from "../tx/flow";
import { WSOL_MINT } from "../tx/constants";
import { bytesToB64 } from "../tx/wire";
import { verifySignedBytes } from "../tx/signed";
import { obligationValues } from "./accounts";
import { actionFarm, ataFor, buildKaminoActionTx, obligationFarmState, type KaminoActionKind } from "./build";
import { KAMINO_SOL_RESERVE_LAMPORTS, U64_MAX } from "./constants";
import { assertKaminoIntent, type KaminoGuardResult, type KaminoIntent } from "./guard";
import { afterDeposit, afterRepay, metrics, type KMetrics } from "./math";
import { debtBaseUnits, readObligation, type FreshObligation } from "./read";

/** An action that pays the whole debt: the wallet must cover it plus this margin (interest accrues until it lands). */
export const REPAY_ALL_MARGIN_BPS = 10n;

export const rpcGma = (o: RpcOptions = {}) => async (keys: string[]) => (await getMultipleAccounts(keys, o)).data;

export interface Balances {
  lamports: bigint;
  /** Base units of the leg's token in the owner's token account (SOL: lamports minus the reserve kept for fees). */
  spendable: bigint;
}

export async function readBalances(owner: string, mint: string, tokenProgram: string, o: RpcOptions = {}): Promise<Balances> {
  const bal = await rpc<{ value: number }>("getBalance", [owner, { commitment: "confirmed" }], o);
  const lamports = BigInt(bal.value);
  if (mint === WSOL_MINT) return { lamports, spendable: lamports > KAMINO_SOL_RESERVE_LAMPORTS ? lamports - KAMINO_SOL_RESERVE_LAMPORTS : 0n };
  const tok = await rpc<{ value: { amount: string } }>("getTokenAccountBalance", [ataFor(mint, owner, tokenProgram), { commitment: "confirmed" }], o)
    .then((r) => BigInt(r.value.amount))
    .catch(() => 0n);
  return { lamports, spendable: tok };
}

/** What `amount` (base units; U64_MAX = all of the debt) does to the fresh state, by our model. */
export function predict(f: FreshObligation, kind: KaminoActionKind, reserve: string, amount: bigint): KMetrics {
  const legs = kind === "repay" ? f.state.debt : f.state.collateral;
  const leg = legs.find((l) => l.reserve === reserve);
  if (!leg) throw new Error("no such leg");
  const tokens = amount === U64_MAX ? leg.amount : Number(amount) / 10 ** leg.decimals;
  return metrics(kind === "repay" ? afterRepay(f.state, reserve, tokens) : afterDeposit(f.state, reserve, tokens));
}

export interface KSim {
  ok: boolean;
  unitsConsumed: number | null;
  logs: string[];
  error: string | null;
  feeLamports: bigint;
  /** Kamino's own buffer after the action (from the simulated obligation after the trailing refresh), when available. */
  kaminoBuffer: number | null;
  /** Debt fully repaid in the simulation. */
  debtCleared: boolean;
}

export interface KPrepared {
  tx: VersionedTransaction;
  base64: string;
  guard: KaminoGuardResult;
  intent: KaminoIntent;
  blockhash: string;
  lastValidBlockHeight: number;
  sim: KSim;
  before: KMetrics;
  predicted: KMetrics;
  balances: Balances;
  preparedAt: number;
}

/**
 * Fresh read -> balance checks -> build -> guard -> simulate. Throws on precondition / guard failure.
 * `amount` in base units, or "all" (repay the whole debt: u64::MAX, the program repays exactly what is owed).
 */
export async function prepareKaminoAction(a: {
  obligation: string;
  wallet: string;
  kind: KaminoActionKind;
  reserve: string;
  amount: bigint | "all";
  signal?: AbortSignal;
}): Promise<{ fresh: FreshObligation; prepared: KPrepared }> {
  const o = { signal: a.signal };
  const fresh = await readObligation(a.obligation, rpcGma(o), a.kind);
  const ob = fresh.obligation;
  if (ob.owner !== a.wallet) throw new Error("This wallet does not own the obligation");
  if (ob.referrer) throw new Error("This obligation has a referrer: not supported here yet. Use Kamino's app.");
  const r = fresh.reserves.get(a.reserve);
  if (!r) throw new Error("Reserve not part of this obligation");
  if (r.status !== 0) throw new Error("This reserve is not active");
  if (a.kind === "repay" && r.debtTermSeconds > 0) throw new Error("Fixed-term debt: an early repay can cost the remaining interest. Not supported here; use Kamino's app.");
  const farm = actionFarm(a.kind, r);
  if (farm && !fresh.farmStates.get(obligationFarmState(farm, ob.address)))
    throw new Error("This reserve has a rewards farm your obligation is not set up in yet. Not supported here; use Kamino's app.");
  const legs = a.kind === "repay" ? fresh.state.debt : fresh.state.collateral;
  const leg = legs.find((l) => l.reserve === a.reserve);
  if (!leg) throw new Error(a.kind === "repay" ? "No debt in this reserve" : "No collateral in this reserve");
  const balances = await readBalances(a.wallet, r.mint, r.tokenProgram, o);
  const isSol = r.mint === WSOL_MINT;
  const debt = a.kind === "repay" ? debtBaseUnits(fresh, a.reserve) : 0n;
  let amount: bigint;
  let wrapLamports: bigint | undefined;
  if (a.amount === "all" || (a.kind === "repay" && a.amount >= debt)) {
    if (a.kind !== "repay") throw new Error("Enter an amount");
    // Whole debt: u64::MAX; the wallet must cover the debt plus a small margin for interest until it lands.
    const need = debt + (debt * REPAY_ALL_MARGIN_BPS) / 10_000n + 1n;
    if (balances.spendable < need)
      throw new Error(`Not enough ${leg.symbol} to repay all of it: need about ${formatUnits(need, leg.decimals)}, have ${formatUnits(balances.spendable, leg.decimals)}`);
    amount = U64_MAX;
    wrapLamports = isSol ? need : undefined;
  } else {
    amount = a.amount;
    if (amount <= 0n) throw new Error("Enter an amount greater than 0");
    if (balances.spendable < amount)
      throw new Error(`Not enough ${leg.symbol}: have ${formatUnits(balances.spendable, leg.decimals)}${isSol ? " (after ~0.005 SOL kept for fees)" : ""}`);
    wrapLamports = isSol ? amount : undefined;
  }
  if (!isSol && balances.lamports < KAMINO_SOL_RESERVE_LAMPORTS)
    throw new Error(`Not enough SOL for fees: keep at least ${formatUnits(KAMINO_SOL_RESERVE_LAMPORTS, 9)} SOL`);

  const bh = await rpc<{ value: { blockhash: string; lastValidBlockHeight: number } }>("getLatestBlockhash", [{ commitment: "confirmed" }], o);
  const { tx } = buildKaminoActionTx({ kind: a.kind, owner: a.wallet, obligation: ob, reserves: fresh.reserves, reserve: r, amount, wrapLamports, recentBlockhash: bh.value.blockhash });
  const bytes = tx.serialize();
  const intent: KaminoIntent = { wallet: a.wallet, kind: a.kind, obligation: ob, reserves: fresh.reserves, reserve: a.reserve, amount, wrapLamports };
  const guard = assertKaminoIntent(bytes, intent);
  const base64 = bytesToB64(bytes);
  const sim = await simulateKamino(base64, guard, o);
  return {
    fresh,
    prepared: {
      tx, base64, guard, intent, blockhash: bh.value.blockhash, lastValidBlockHeight: bh.value.lastValidBlockHeight, sim,
      before: metrics(fresh.state), predicted: predict(fresh, a.kind, a.reserve, amount), balances, preparedAt: Date.now(),
    },
  };
}

export async function simulateKamino(base64: string, guard: KaminoGuardResult, o: RpcOptions = {}): Promise<KSim> {
  const r = await rpc<{ value: { err: unknown; logs: string[] | null; unitsConsumed?: number; accounts?: ({ data: [string, string] } | null)[] | null } }>(
    "simulateTransaction",
    [base64, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", accounts: { encoding: "base64", addresses: [guard.obligation] } }],
    o,
  );
  const logs = r.value.logs ?? [];
  const feeLamports = 5000n + (BigInt(guard.cuLimit) * guard.cuPrice + 999_999n) / 1_000_000n;
  const ok = r.value.err === null;
  let kaminoBuffer: number | null = null;
  let debtCleared = false;
  const acc = r.value.accounts?.[0];
  if (ok && guard.postRefresh && acc) {
    try {
      const v = obligationValues(b64ToBytes(acc.data[0]));
      kaminoBuffer = v.buffer;
      debtCleared = v.bfAdjustedDebtUsd === 0;
    } catch {}
  }
  return { ok, unitsConsumed: r.value.unitsConsumed ?? null, logs, error: ok ? null : describeSimError(r.value.err, logs), feeLamports, kaminoBuffer, debtCleared };
}

/** Checks the wallet's signed bytes against the guarded message and the same intent; returns what to broadcast. */
export function verifySignedKamino(signed: Uint8Array, guardedMessage: Uint8Array, intent: KaminoIntent) {
  return verifySignedBytes(signed, guardedMessage, (b) => assertKaminoIntent(b, intent));
}

// ---- after signing: one atomic transaction (no keeper), so the outcome is the transaction's own -----------------------
export type KStatus =
  | { k: "sending" }
  | { k: "submitted" }
  | { k: "refused-checking"; error: string }
  | { k: "unknown"; reason: string }
  | { k: "confirmed" }
  | { k: "failed"; error: string }
  | { k: "expired"; refused?: string };

export const isKTerminal = (s: KStatus) => s.k === "confirmed" || s.k === "failed" || s.k === "expired";

export interface KFacts {
  send: "pending" | "accepted" | "no-answer" | { refused: string };
  sig?: { found: false } | { found: true; err: unknown; status: "processed" | "confirmed" | "finalized" };
  finalizedHeight?: number;
  lastValidBlockHeight: number;
  readFailed: boolean;
}

/** Pure: what the facts say. Confirmed without an error = done (repay / deposit is atomic). */
export function classifyK(f: KFacts): KStatus {
  const s = f.sig;
  if (s?.found && s.err) return { k: "failed", error: typeof s.err === "string" ? s.err : JSON.stringify(s.err).slice(0, 200) };
  if (s?.found && (s.status === "confirmed" || s.status === "finalized")) return { k: "confirmed" };
  const expired = f.finalizedHeight !== undefined && f.finalizedHeight > f.lastValidBlockHeight;
  if (expired && s && !s.found) return typeof f.send === "object" ? { k: "expired", refused: f.send.refused } : { k: "expired" };
  if (typeof f.send === "object") return { k: "refused-checking", error: f.send.refused };
  if (f.readFailed && !s?.found) return { k: "unknown", reason: "cannot read the transaction status from the RPC right now" };
  if (f.send === "pending" && !s?.found) return { k: "sending" };
  return { k: "submitted" };
}

/** Per-obligation record of a signed action whose outcome is not known yet (this browser only): blocks a second one. */
export interface KPending {
  v: 1;
  obligation: string;
  owner: string;
  signature: string;
  lastValidBlockHeight: number;
  /** "Repay 12.5 USDC" (display). */
  label: string;
  createdAt: number;
}
interface KV { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void }
const kvBrowser = (): KV | null => {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
};
export const kPendingKey = (obligation: string) => `lg:pending-kamino:v1:${obligation}`;
export function loadKPending(obligation: string, kv: KV | null = kvBrowser()): KPending | null {
  try {
    const raw = kv?.getItem(kPendingKey(obligation));
    if (!raw) return null;
    const r = JSON.parse(raw) as KPending;
    return r?.v === 1 && r.obligation === obligation && typeof r.signature === "string" && typeof r.lastValidBlockHeight === "number" ? r : null;
  } catch {
    return null;
  }
}
/** False when the record could not be stored: the caller must not broadcast. */
export function saveKPending(r: KPending, kv: KV | null = kvBrowser()): boolean {
  if (!kv) return false;
  try {
    kv.setItem(kPendingKey(r.obligation), JSON.stringify(r));
    return true;
  } catch {
    return false;
  }
}
export function clearKPending(obligation: string, kv: KV | null = kvBrowser()): void {
  try {
    kv?.removeItem(kPendingKey(obligation));
  } catch {}
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((res, rej) => {
    if (signal?.aborted) return rej(new Error("aborted"));
    const t = setTimeout(res, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), rej(new Error("aborted"))), { once: true });
  });

/** Broadcasts (when `base64` is given) and watches a signed action until a terminal state; clears the record then. */
export async function watchKamino(a: { rec: KPending; base64?: string; onState: (s: KStatus) => void; signal?: AbortSignal }): Promise<KStatus> {
  const reader = rpcReader({ signal: a.signal, retries: 1 });
  const send = a.base64 ? sendSigned(a.base64) : null;
  let sendRes: KFacts["send"] = send ? "pending" : "no-answer";
  send?.then(() => (sendRes = "accepted"), (e) => (sendRes = sendOutcome(e)));
  let f: KFacts = { send: sendRes, lastValidBlockHeight: a.rec.lastValidBlockHeight, readFailed: false };
  if (send) a.onState(classifyK(f));
  const t0 = Date.now();
  for (;;) {
    if (send && sendRes === "pending") await Promise.race([send.catch(() => {}), sleep(1500, a.signal)]);
    f = { ...f, send: sendRes, readFailed: false };
    try {
      const sig = await reader.sigStatus(a.rec.signature);
      f.sig = sig.found ? { found: true, err: sig.err, status: sig.status } : { found: false };
      if (!sig.found || sig.status === "processed") f.finalizedHeight = await reader.finalizedHeight();
    } catch {
      f.readFailed = true;
    }
    const st = classifyK(f);
    a.onState(st);
    if (isKTerminal(st)) {
      clearKPending(a.rec.obligation);
      return st;
    }
    await sleep(Date.now() - t0 < 120_000 ? 2000 : 6000, a.signal);
  }
}

export { bytesToB64 };

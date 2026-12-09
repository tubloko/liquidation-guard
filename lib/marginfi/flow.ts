// marginfi repay / add-collateral flow (browser): fresh read, wallet balances, build -> guard -> simulate, and tracking
// after the user signs in their own wallet. Nothing here signs; the only signature request is wallet.signTransaction in
// the sheet, and only for bytes that passed assertMarginfiIntent and a successful simulation. The signed bytes are then
// checked again (byte-identical message + guard) and broadcast through the same path as the other actions.
// The simulation returns the account as the program leaves it; its balances are valued with our rule ("after, from the
// simulated balances"), next to our prediction from the amount.
import type { VersionedTransaction } from "@solana/web3.js";
import { b64ToBytes } from "../jupiter/bytes";
import { rpc, type RpcOptions } from "../rpc/client";
import { describeSimError, formatUnits, rpcReader, sendOutcome, sendSigned } from "../tx/flow";
import { WSOL_MINT } from "../tx/constants";
import { bytesToB64 } from "../tx/wire";
import { verifySignedBytes } from "../tx/signed";
import { metrics, type KMetrics } from "../kamino/math";
import { isAsset, isLiability, parseAccountRefs } from "./accounts";
import { ataFor, buildMarginfiActionTx, type MarginfiActionKind } from "./build";
import { ACCOUNT_BLOCKING_FLAGS, BANK_OPERATIONAL, BANK_TOKENLESS_REPAYMENTS, MARGINFI_SOL_RESERVE_LAMPORTS, STANDARD_ASSET_TAGS } from "./constants";
import { assertMarginfiIntent, type MarginfiGuardResult, type MarginfiIntent } from "./guard";
import { debtBaseUnits, predictAfter, readAccount, stateOf, type FreshAccount, type Gmo } from "./read";

/** Repaying the whole debt: the wallet must cover it plus this margin (interest accrues until it lands). */
export const REPAY_ALL_MARGIN_BPS = 10n;

/** getMultipleAccounts with each account's owner program (chunks of 100). */
export const rpcGmo = (o: RpcOptions = {}): Gmo => async (keys) => {
  const out: ({ data: Uint8Array; owner: string } | null)[] = [];
  for (let i = 0; i < keys.length; i += 100) {
    const r = await rpc<{ value: ({ data: [string, string]; owner: string } | null)[] }>("getMultipleAccounts", [keys.slice(i, i + 100), { encoding: "base64", commitment: "confirmed" }], o);
    for (const v of r.value) out.push(v ? { data: b64ToBytes(v.data[0]), owner: v.owner } : null);
  }
  return out;
};

export interface Balances {
  lamports: bigint;
  /** Base units of the token in the owner's token account (SOL: lamports minus the reserve kept for fees). */
  spendable: bigint;
}

export async function readBalances(owner: string, mint: string, tokenProgram: string, o: RpcOptions = {}): Promise<Balances> {
  const bal = await rpc<{ value: number }>("getBalance", [owner, { commitment: "confirmed" }], o);
  const lamports = BigInt(bal.value);
  if (mint === WSOL_MINT) return { lamports, spendable: lamports > MARGINFI_SOL_RESERVE_LAMPORTS ? lamports - MARGINFI_SOL_RESERVE_LAMPORTS : 0n };
  const tok = await rpc<{ value: { amount: string } }>("getTokenAccountBalance", [ataFor(mint, owner, tokenProgram), { commitment: "confirmed" }], o)
    .then((r) => BigInt(r.value.amount))
    .catch(() => 0n);
  return { lamports, spendable: tok };
}

/** Base units below which a partial repay would leave a liability the program refuses (under one liability share)
 *  or one it would not take (more than the debt): such an amount becomes "repay all". */
export function repayDust(f: FreshAccount, bank: string): bigint {
  const B = f.mbanks.get(bank);
  return B ? BigInt(Math.ceil(B.liabShareValue)) + 1n : 1n;
}

/** What `amount` (base units, or "all") does to the fresh state, by our model. */
export function predict(f: FreshAccount, kind: MarginfiActionKind, bank: string, amount: bigint | "all"): KMetrics {
  const leg = (kind === "repay" ? f.state.debt : f.state.collateral).find((l) => l.reserve === bank);
  if (!leg) throw new Error("no such leg");
  return predictAfter(f, kind, bank, amount === "all" ? "all" : Number(amount) / 10 ** leg.decimals);
}

/** Why this leg cannot be acted on here, or null. */
export function unsupported(f: FreshAccount, kind: MarginfiActionKind, bank: string): string | null {
  const a = f.account;
  if ((a.flags & ACCOUNT_BLOCKING_FLAGS) !== 0n) return "This marginfi account is locked right now (disabled, frozen, in a flash loan or being liquidated). Use marginfi's app.";
  const B = f.banks.get(bank);
  const bal = a.balances.find((b) => b.bank === bank);
  if (!B || !bal) return "Bank not part of this account";
  if (kind === "repay" && !isLiability(bal)) return "No debt in this bank";
  if (kind === "deposit" && !isAsset(bal)) return "No collateral in this bank";
  if (!STANDARD_ASSET_TAGS.has(B.assetTag)) return "This collateral sits in a Kamino, Drift, Solend or Jupiter Lend bank, which needs another instruction. Not supported here; use marginfi's app.";
  const m = f.mints.get(B.mint);
  if (m?.transferFee) return "This token charges a transfer fee. Not supported here; use marginfi's app.";
  if (kind === "deposit" && (B.operationalState !== BANK_OPERATIONAL || (B.flags & BANK_TOKENLESS_REPAYMENTS) !== 0n)) return "This bank is not taking deposits right now.";
  if (kind === "repay" && [0, 3, 4].includes(B.operationalState)) return "This bank is paused right now.";
  return null;
}

export interface MSim {
  ok: boolean;
  unitsConsumed: number | null;
  logs: string[];
  error: string | null;
  feeLamports: bigint;
  /** Our rule on the balances the program leaves after the action (null when the simulation failed). */
  simBuffer: number | null;
  /** No debt left in the simulated account. */
  debtCleared: boolean;
}

export interface MPrepared {
  tx: VersionedTransaction;
  base64: string;
  guard: MarginfiGuardResult;
  intent: MarginfiIntent;
  blockhash: string;
  lastValidBlockHeight: number;
  sim: MSim;
  before: KMetrics;
  predicted: KMetrics;
  balances: Balances;
  preparedAt: number;
}

/**
 * Fresh read -> checks -> build -> guard -> simulate. Throws on precondition / guard failure. `amount` in base units, or
 * "all" (repay the whole debt: repay_all, the program takes exactly what is owed and closes the balance).
 */
export async function prepareMarginfiAction(a: {
  account: string;
  wallet: string;
  kind: MarginfiActionKind;
  bank: string;
  amount: bigint | "all";
  signal?: AbortSignal;
}): Promise<{ fresh: FreshAccount; prepared: MPrepared }> {
  const o = { signal: a.signal };
  const fresh = await readAccount(a.account, rpcGmo(o));
  if (fresh.account.authority !== a.wallet) throw new Error("This wallet does not own the marginfi account");
  const why = unsupported(fresh, a.kind, a.bank);
  if (why) throw new Error(why);
  const B = fresh.banks.get(a.bank)!;
  const mint = fresh.mints.get(B.mint)!;
  const leg = (a.kind === "repay" ? fresh.state.debt : fresh.state.collateral).find((l) => l.reserve === a.bank);
  if (!leg) throw new Error(a.kind === "repay" ? "No debt in this bank" : "No collateral in this bank");
  const balances = await readBalances(a.wallet, B.mint, mint.tokenProgram, o);
  const isSol = B.mint === WSOL_MINT;
  const debt = a.kind === "repay" ? debtBaseUnits(fresh, a.bank) : 0n;
  let amount: bigint, repayAll = false, wrapLamports: bigint | undefined;
  if (a.amount === "all" || (a.kind === "repay" && a.amount + repayDust(fresh, a.bank) >= debt)) {
    if (a.kind !== "repay") throw new Error("Enter an amount");
    // Whole debt: repay_all; the wallet must cover the debt plus a small margin for interest until it lands.
    const need = debt + (debt * REPAY_ALL_MARGIN_BPS) / 10_000n + 1n;
    if (balances.spendable < need)
      throw new Error(`Not enough ${leg.symbol} to repay all of it: need about ${formatUnits(need, leg.decimals)}, have ${formatUnits(balances.spendable, leg.decimals)}`);
    (amount = need), (repayAll = true);
    wrapLamports = isSol ? need : undefined;
  } else {
    amount = a.amount;
    if (amount <= 0n) throw new Error("Enter an amount greater than 0");
    if (balances.spendable < amount)
      throw new Error(`Not enough ${leg.symbol}: have ${formatUnits(balances.spendable, leg.decimals)}${isSol ? " (after ~0.005 SOL kept for fees)" : ""}`);
    wrapLamports = isSol ? amount : undefined;
  }
  if (!isSol && balances.lamports < MARGINFI_SOL_RESERVE_LAMPORTS)
    throw new Error(`Not enough SOL for fees: keep at least ${formatUnits(MARGINFI_SOL_RESERVE_LAMPORTS, 9)} SOL`);

  const bh = await rpc<{ value: { blockhash: string; lastValidBlockHeight: number } }>("getLatestBlockhash", [{ commitment: "confirmed" }], o);
  const intent: MarginfiIntent = { wallet: a.wallet, kind: a.kind, account: fresh.account, bank: B, tokenProgram: mint.tokenProgram, amount, repayAll, wrapLamports };
  const { tx } = buildMarginfiActionTx({ ...intent, owner: a.wallet, recentBlockhash: bh.value.blockhash });
  const bytes = tx.serialize();
  const guard = assertMarginfiIntent(bytes, intent);
  const base64 = bytesToB64(bytes);
  const sim = await simulateMarginfi(base64, guard, fresh, o);
  return {
    fresh,
    prepared: {
      tx, base64, guard, intent, blockhash: bh.value.blockhash, lastValidBlockHeight: bh.value.lastValidBlockHeight, sim,
      before: metrics(fresh.state), predicted: predict(fresh, a.kind, a.bank, repayAll ? "all" : amount), balances, preparedAt: Date.now(),
    },
  };
}

export async function simulateMarginfi(base64: string, guard: MarginfiGuardResult, fresh: FreshAccount, o: RpcOptions = {}): Promise<MSim> {
  const r = await rpc<{ value: { err: unknown; logs: string[] | null; unitsConsumed?: number; accounts?: ({ data: [string, string] } | null)[] | null } }>(
    "simulateTransaction",
    [base64, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", accounts: { encoding: "base64", addresses: [guard.account] } }],
    o,
  );
  const logs = r.value.logs ?? [];
  const feeLamports = 5000n + (BigInt(guard.cuLimit) * guard.cuPrice + 999_999n) / 1_000_000n;
  const ok = r.value.err === null;
  let simBuffer: number | null = null, debtCleared = false;
  const acc = r.value.accounts?.[0];
  if (ok && acc) {
    try {
      const post = parseAccountRefs(guard.account, b64ToBytes(acc.data[0]));
      const m = metrics(stateOf(post.balances, fresh, fresh.state.solPrice));
      simBuffer = m.buffer;
      debtCleared = m.weightedDebt === 0;
    } catch {}
  }
  return { ok, unitsConsumed: r.value.unitsConsumed ?? null, logs, error: ok ? null : describeSimError(r.value.err, logs), feeLamports, simBuffer, debtCleared };
}

/** Checks the wallet's signed bytes against the guarded message and the same intent; returns what to broadcast. */
export function verifySignedMarginfi(signed: Uint8Array, guardedMessage: Uint8Array, intent: MarginfiIntent) {
  return verifySignedBytes(signed, guardedMessage, (b) => assertMarginfiIntent(b, intent));
}

// ---- after signing: one atomic transaction, so the outcome is the transaction's own ------------------------------------
export type MStatus =
  | { k: "sending" }
  | { k: "submitted" }
  | { k: "refused-checking"; error: string }
  | { k: "unknown"; reason: string }
  | { k: "confirmed" }
  | { k: "failed"; error: string }
  | { k: "expired"; refused?: string };

export const isMTerminal = (s: MStatus) => s.k === "confirmed" || s.k === "failed" || s.k === "expired";

export interface MFacts {
  send: "pending" | "accepted" | "no-answer" | { refused: string };
  sig?: { found: false } | { found: true; err: unknown; status: "processed" | "confirmed" | "finalized" };
  finalizedHeight?: number;
  lastValidBlockHeight: number;
  readFailed: boolean;
}

/** Pure: what the facts say. Confirmed without an error = done (repay / deposit is atomic). */
export function classifyM(f: MFacts): MStatus {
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

/** Per-account record of a signed action whose outcome is not known yet (this browser only): blocks a second one. */
export interface MPending {
  v: 1;
  account: string;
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
export const mPendingKey = (account: string) => `lg:pending-marginfi:v1:${account}`;
export function loadMPending(account: string, kv: KV | null = kvBrowser()): MPending | null {
  try {
    const raw = kv?.getItem(mPendingKey(account));
    if (!raw) return null;
    const r = JSON.parse(raw) as MPending;
    return r?.v === 1 && r.account === account && typeof r.signature === "string" && typeof r.lastValidBlockHeight === "number" ? r : null;
  } catch {
    return null;
  }
}
/** False when the record could not be stored: the caller must not broadcast. */
export function saveMPending(r: MPending, kv: KV | null = kvBrowser()): boolean {
  if (!kv) return false;
  try {
    kv.setItem(mPendingKey(r.account), JSON.stringify(r));
    return true;
  } catch {
    return false;
  }
}
export function clearMPending(account: string, kv: KV | null = kvBrowser()): void {
  try {
    kv?.removeItem(mPendingKey(account));
  } catch {}
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((res, rej) => {
    if (signal?.aborted) return rej(new Error("aborted"));
    const t = setTimeout(res, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), rej(new Error("aborted"))), { once: true });
  });

/** Broadcasts (when `base64` is given) and watches a signed action until a terminal state; clears the record then. */
export async function watchMarginfi(a: { rec: MPending; base64?: string; onState: (s: MStatus) => void; signal?: AbortSignal }): Promise<MStatus> {
  const reader = rpcReader({ signal: a.signal, retries: 1 });
  const send = a.base64 ? sendSigned(a.base64) : null;
  let sendRes: MFacts["send"] = send ? "pending" : "no-answer";
  send?.then(() => (sendRes = "accepted"), (e) => (sendRes = sendOutcome(e)));
  let f: MFacts = { send: sendRes, lastValidBlockHeight: a.rec.lastValidBlockHeight, readFailed: false };
  if (send) a.onState(classifyM(f));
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
    const st = classifyM(f);
    a.onState(st);
    if (isMTerminal(st)) {
      clearMPending(a.rec.account);
      return st;
    }
    await sleep(Date.now() - t0 < 120_000 ? 2000 : 6000, a.signal);
  }
}

// Add-collateral flow helpers (browser): fresh reads, preview, build -> guard -> simulate, and tracking after the user
// signs in their own wallet. Nothing here signs; the only signature request is wallet.signTransaction in the UI, and
// only for bytes that passed assertOnlyExpectedInstructions and a successful simulation. The signed bytes are then
// checked again (lib/tx/signed.ts: byte-identical message + guard) and broadcast by sendSigned below.
import { POSITION_OFFSETS, decodeCustody, decodePosition, type Custody, type PositionCore } from "../jupiter/layout";
import { getMultipleAccounts, rpc, type RpcOptions } from "../rpc/client";
import { liquidationPrice } from "../risk-core/jupiterMath";
import { b64ToBytes } from "../jupiter/bytes";
import { buildAddCollateralTx, ataAddress, randomCounter, slippageBound, type PositionRef } from "./build";
import { assertOnlyExpectedInstructions, type GuardResult, type Intent } from "./guard";
import { bytesToB64 } from "./wire";
import { SLIPPAGE_FRACTION, SOL_RESERVE_LAMPORTS, USDC_MINT, USDT_MINT, WSOL_MINT } from "./constants";
import type { VersionedTransaction } from "@solana/web3.js";

export const SUPPORTED_COLLATERAL: Record<string, { symbol: string; decimals: number }> = {
  [WSOL_MINT]: { symbol: "SOL", decimals: 9 },
  [USDC_MINT]: { symbol: "USDC", decimals: 6 },
  [USDT_MINT]: { symbol: "USDT", decimals: 6 },
};

/** "1.5" -> 1500000n for 6 decimals. Exact, no floats. Returns null for invalid / too many decimals. */
export function parseAmount(s: string, decimals: number): bigint | null {
  const t = s.trim();
  if (!/^\d+(\.\d*)?$|^\.\d+$/.test(t)) return null;
  const [i, f = ""] = t.split(".");
  if (f.length > decimals) return null;
  return BigInt(i || "0") * 10n ** BigInt(decimals) + BigInt((f + "0".repeat(decimals)).slice(0, decimals) || "0");
}
export function formatUnits(v: bigint, decimals: number): string {
  const s = v.toString().padStart(decimals + 1, "0");
  const f = s.slice(-decimals).replace(/0+$/, "");
  return s.slice(0, -decimals) + (f ? "." + f : "");
}

export interface FreshState {
  ref: PositionRef;
  core: PositionCore;
  custody: Custody;
  collateralCustody: Custody;
  inputMint: string;
  readAt: number;
}

/** Re-reads the position and both custodies (one getMultipleAccounts). */
export async function readFresh(position: string, custody: string, collateralCustody: string, o: RpcOptions = {}): Promise<FreshState> {
  const { data } = await getMultipleAccounts([position, custody, collateralCustody], o);
  if (!data[0]) throw new Error("Position account not found (closed?)");
  const p = decodePosition(data[0]);
  if (p.sizeUsd === 0n) throw new Error("Position is closed (size 0)");
  if (p.custody !== custody || p.collateralCustody !== collateralCustody) throw new Error("Position does not match its custodies");
  const c = decodeCustody(data[1]!), cc = decodeCustody(data[2]!);
  return {
    ref: { address: position, owner: p.owner, pool: p.pool, custody, collateralCustody, side: p.side },
    core: { side: p.side, price: p.price, sizeUsd: p.sizeUsd, collateralUsd: p.collateralUsd, cumulativeInterestSnapshot: p.cumulativeInterestSnapshot },
    custody: c,
    collateralCustody: cc,
    inputMint: cc.mint,
    readAt: Date.now(),
  };
}

export interface Preview {
  addedUsd: number;
  liqBefore: number;
  liqAfter: number;
  distBefore: number;
  distAfter: number;
  collateralAfterUsd: number;
  leverageAfter: number;
}

/** New liquidation price if `amount` (token units) is credited at `tokenPriceUsd` (≈: the keeper prices it at fill). */
export function previewAdd(s: Pick<FreshState, "core" | "custody" | "collateralCustody">, amount: bigint, decimals: number, tokenPriceUsd: number, mark: number, nowSec: number): Preview {
  const addedUsd = (Number(amount) / 10 ** decimals) * tokenPriceUsd;
  const delta = BigInt(Math.floor(addedUsd * 1e6));
  const before = liquidationPrice(s.core, s.custody, s.collateralCustody, { nowSec: BigInt(nowSec) });
  const after = liquidationPrice(s.core, s.custody, s.collateralCustody, { nowSec: BigInt(nowSec), collateralDeltaUsd: delta });
  const lb = Number(before.liquidationPrice) / 1e6, la = Number(after.liquidationPrice) / 1e6;
  const d = (liq: number) => (s.core.side === "long" ? (mark - liq) / mark : (liq - mark) / mark);
  const collAfter = Number(s.core.collateralUsd + delta) / 1e6;
  return { addedUsd, liqBefore: lb, liqAfter: la, distBefore: d(lb), distAfter: d(la), collateralAfterUsd: collAfter, leverageAfter: Number(s.core.sizeUsd) / 1e6 / collAfter };
}

export interface Prepared {
  tx: VersionedTransaction;
  base64: string;
  guard: GuardResult;
  intent: Intent;
  blockhash: string;
  lastValidBlockHeight: number;
  sim: SimResult;
  balances: { lamports: bigint; token: bigint | null };
  preparedAt: number;
}
export interface SimResult {
  ok: boolean;
  unitsConsumed: number | null;
  logs: string[];
  error: string | null;
  feeLamports: bigint;
}

export function describeSimError(err: unknown, logs: string[]): string {
  const msg = logs.map((l) => /Error Message: (.*)$/.exec(l)?.[1]).find(Boolean);
  if (msg) return msg;
  const custom = logs.map((l) => /custom program error: (0x[0-9a-f]+)/i.exec(l)?.[1]).find(Boolean);
  if (custom) return `program error ${custom}`;
  if (logs.some((l) => /insufficient (lamports|funds)/i.test(l))) return "insufficient funds";
  if (typeof err === "string") return err;
  return JSON.stringify(err)?.slice(0, 200) ?? "simulation failed";
}

/** Fresh read -> balance checks -> build -> guard -> simulate. Throws on precondition / guard failure. */
export async function prepareAddCollateral(a: {
  position: string; custody: string; collateralCustody: string; wallet: string; amount: bigint; mark: number; signal?: AbortSignal;
}): Promise<{ fresh: FreshState; prepared: Prepared }> {
  const o = { signal: a.signal };
  const fresh = await readFresh(a.position, a.custody, a.collateralCustody, o);
  if (fresh.ref.owner !== a.wallet) throw new Error("This wallet does not own the position");
  const col = SUPPORTED_COLLATERAL[fresh.inputMint];
  if (!col) throw new Error("Collateral token not supported (SOL, USDC, USDT only)");
  if (a.amount <= 0n) throw new Error("Enter an amount greater than 0");
  const [bal, tok] = await Promise.all([
    rpc<{ value: number }>("getBalance", [a.wallet, { commitment: "confirmed" }], o),
    fresh.inputMint === WSOL_MINT
      ? Promise.resolve(null)
      : rpc<{ value: { amount: string } }>("getTokenAccountBalance", [ataAddress(fresh.inputMint, a.wallet), { commitment: "confirmed" }], o)
          .then((r) => BigInt(r.value.amount))
          .catch(() => 0n),
  ]);
  const lamports = BigInt(bal.value);
  const needLamports = (fresh.inputMint === WSOL_MINT ? a.amount : 0n) + SOL_RESERVE_LAMPORTS;
  if (lamports < needLamports)
    throw new Error(`Not enough SOL: need ${formatUnits(needLamports, 9)} SOL (amount + ~0.006 SOL for refundable rent and fees), have ${formatUnits(lamports, 9)}`);
  if (tok !== null && tok < a.amount) throw new Error(`Not enough ${col.symbol}: have ${formatUnits(tok, col.decimals)}`);

  const bh = await rpc<{ value: { blockhash: string; lastValidBlockHeight: number } }>("getLatestBlockhash", [{ commitment: "confirmed" }], o);
  const priceSlippage = slippageBound(fresh.ref.side, a.mark, SLIPPAGE_FRACTION);
  const { tx } = buildAddCollateralTx({ position: fresh.ref, inputMint: fresh.inputMint, amount: a.amount, priceSlippage, counter: randomCounter(), recentBlockhash: bh.value.blockhash });
  const bytes = tx.serialize();
  // Band: the builder's bound must sit between the mark and mark +-15% on the protective side.
  const lo = slippageBound(fresh.ref.side, a.mark, fresh.ref.side === "long" ? 0 : 0.15);
  const hi = slippageBound(fresh.ref.side, a.mark, fresh.ref.side === "long" ? 0.15 : 0);
  const intent: Intent = { wallet: a.wallet, position: fresh.ref, inputMint: fresh.inputMint, amount: a.amount, slippage: { min: lo < hi ? lo : hi, max: lo < hi ? hi : lo } };
  const guard = assertOnlyExpectedInstructions(bytes, intent);
  const base64 = bytesToB64(bytes);
  const sim = await simulate(base64, guard, o);
  return { fresh, prepared: { tx, base64, guard, intent, blockhash: bh.value.blockhash, lastValidBlockHeight: bh.value.lastValidBlockHeight, sim, balances: { lamports, token: tok }, preparedAt: Date.now() } };
}

export async function simulate(base64: string, guard: GuardResult, o: RpcOptions = {}): Promise<SimResult> {
  const r = await rpc<{ value: { err: unknown; logs: string[] | null; unitsConsumed?: number } }>(
    "simulateTransaction",
    [base64, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }],
    o,
  );
  const logs = r.value.logs ?? [];
  const feeLamports = 5000n + (BigInt(guard.cuLimit) * guard.cuPrice + 999_999n) / 1_000_000n;
  return { ok: r.value.err === null, unitsConsumed: r.value.unitsConsumed ?? null, logs, error: r.value.err === null ? null : describeSimError(r.value.err, logs), feeLamports };
}

/**
 * Broadcasts a signed, re-verified transaction (lib/tx/signed.ts) through our RPC path with preflight on. Returns the
 * signature the node reports. Throws RpcError when the node refuses (preflight failure: nothing was broadcast) or
 * when the request did not get an answer (status unknown: the caller must track the signature, not retry).
 */
export async function sendSigned(base64: string, o: RpcOptions = {}): Promise<string> {
  return rpc<string>("sendTransaction", [base64, { encoding: "base64", skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 5 }], { ...o, retries: o.retries ?? 1 });
}

// ---- after signing ------------------------------------------------------------------------------------------------
const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((res, rej) => {
    const t = setTimeout(res, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), rej(new Error("aborted"))), { once: true });
  });

export type TrackEvent =
  | { stage: "confirming" }
  | { stage: "failed"; error: string }
  | { stage: "waiting-keeper" }
  | { stage: "filled"; collateralUsdBefore: number; collateralUsdAfter: number }
  | { stage: "returned" }
  | { stage: "pending-timeout" };

/** Polls the signature, then the position (collateral rises = keeper filled) and the request account (closed). */
export async function track(a: { signature: string; position: string; positionRequest: string; collateralUsdBefore: bigint; onEvent: (e: TrackEvent) => void; signal?: AbortSignal; timeoutMs?: number }) {
  const o = { signal: a.signal, retries: 1 };
  const t0 = Date.now(), limit = a.timeoutMs ?? 60_000;
  a.onEvent({ stage: "confirming" });
  for (;;) {
    const r = await rpc<{ value: ({ err: unknown; confirmationStatus?: string } | null)[] }>("getSignatureStatuses", [[a.signature], { searchTransactionHistory: false }], o).catch(() => null);
    const st = r?.value?.[0];
    if (st?.err) return a.onEvent({ stage: "failed", error: JSON.stringify(st.err) });
    if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) break;
    if (Date.now() - t0 > limit) return a.onEvent({ stage: "pending-timeout" });
    await sleep(1500, a.signal);
  }
  a.onEvent({ stage: "waiting-keeper" });
  for (;;) {
    const { data } = await getMultipleAccounts([a.position, a.positionRequest], o).catch(() => ({ data: [undefined, undefined] as (Uint8Array | null | undefined)[] }));
    const pos = data[0];
    if (pos) {
      const coll = new DataView(pos.buffer, pos.byteOffset, pos.byteLength).getBigUint64(POSITION_OFFSETS.collateralUsd, true);
      if (coll > a.collateralUsdBefore) return a.onEvent({ stage: "filled", collateralUsdBefore: Number(a.collateralUsdBefore) / 1e6, collateralUsdAfter: Number(coll) / 1e6 });
      if (data[1] === null) return a.onEvent({ stage: "returned" });
    }
    if (Date.now() - t0 > limit) return a.onEvent({ stage: "pending-timeout" });
    await sleep(2000, a.signal);
  }
}

export const b64 = b64ToBytes;

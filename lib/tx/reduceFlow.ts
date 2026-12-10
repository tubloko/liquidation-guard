// Reduce-part-of-a-position flow helpers (browser): fresh read, preview, build -> guard -> simulate, signed-bytes check.
// Nothing here signs; the only signature request is wallet.signTransaction in the sheet, and only for bytes that passed
// assertReduceIntent and a successful simulation. Tracking after signing reuses watchRequest (lib/tx/flow.ts) with a
// "reduce" record: filled when the position's size fell, closed-unfilled when the keeper closed the request without it.
import type { VersionedTransaction } from "@solana/web3.js";
import { rpc, type RpcOptions } from "../rpc/client";
import { previewCloseAll, previewReduce, type ClosePreview, type ReducePreview } from "../risk-core/jupiterMath";
import { randomCounter } from "./build";
import { REDUCE_MAX_FRACTION, REDUCE_SLIPPAGE_MAX, REDUCE_SOL_RESERVE_LAMPORTS, USDC_MINT } from "./constants";
import { SUPPORTED_COLLATERAL, formatUnits, readFresh, simulate, type FreshState, type SimResult } from "./flow";
import { buildReduceTx, reduceSlippageBound } from "./reduceBuild";
import { assertReduceIntent, type ReduceGuardResult, type ReduceIntent } from "./reduceGuard";
import { verifySignedBytes } from "./signed";
import { bytesToB64 } from "./wire";

/** Smallest size a reduce may close, USD x1e6 (below this the fee rounding dominates). */
export const MIN_REDUCE_USD = 1_000_000n;

/** Size to close for a share of the position (0 < fraction <= REDUCE_MAX_FRACTION), USD x1e6, floored. */
export function sizeForFraction(sizeUsd: bigint, fraction: number): bigint {
  if (!(fraction > 0) || fraction > REDUCE_MAX_FRACTION + 1e-9) throw new Error(`share must be between 0 and ${REDUCE_MAX_FRACTION * 100}%`);
  return (sizeUsd * BigInt(Math.round(fraction * 10_000))) / 10_000n;
}

export interface ReducePrepared {
  tx: VersionedTransaction;
  base64: string;
  guard: ReduceGuardResult;
  intent: ReduceIntent;
  blockhash: string;
  lastValidBlockHeight: number;
  sim: SimResult;
  /** Preview from the same fresh read the transaction was built from (a part). */
  preview: ReducePreview | null;
  /** Preview of a whole-position close (instead of `preview`). */
  closePreview: ClosePreview | null;
  /** Paid out in USDC through the keeper's pool swap (a long only). */
  usdc: boolean;
  /** Position sizeUsd (x1e6) at that read: the tracking baseline. */
  sizeUsdBefore: bigint;
  slippage: number;
  preparedAt: number;
}

/** Fresh read -> checks -> build -> guard -> simulate. Throws on a precondition or guard failure. */
export async function prepareReduce(a: {
  position: string; custody: string; collateralCustody: string; wallet: string;
  /** Share to close; 1 = the whole position (entirePosition), otherwise up to REDUCE_MAX_FRACTION. */
  fraction: number;
  mark: number; slippage: number;
  /** Pay out in USDC (longs only; the keeper swaps in the pool). */
  usdc?: boolean;
  signal?: AbortSignal;
}): Promise<{ fresh: FreshState; prepared: ReducePrepared }> {
  const o: RpcOptions = { signal: a.signal };
  if (!(a.slippage > 0) || a.slippage > REDUCE_SLIPPAGE_MAX + 1e-9) throw new Error(`Price bound must be between 0 and ${REDUCE_SLIPPAGE_MAX * 100}%`);
  const fresh = await readFresh(a.position, a.custody, a.collateralCustody, o);
  if (fresh.ref.owner !== a.wallet) throw new Error("This wallet does not own the position");
  if (!SUPPORTED_COLLATERAL[fresh.inputMint]) throw new Error("Collateral token not supported (SOL, USDC, USDT only)");
  const entire = a.fraction === 1;
  if (a.usdc && fresh.ref.side !== "long") throw new Error("USDC payout is offered for longs only (a short is already paid in its stablecoin)");
  const desiredMint = a.usdc ? USDC_MINT : fresh.inputMint;
  const sizeUsdDelta = entire ? 0n : sizeForFraction(fresh.core.sizeUsd, a.fraction);
  if (!entire && sizeUsdDelta < MIN_REDUCE_USD) throw new Error("The part to close is below $1 of size");
  const nowSec = Math.floor(Date.now() / 1000);
  const st = { core: fresh.core, custody: fresh.custody, collateralCustody: fresh.collateralCustody };
  let preview: ReducePreview | null = null;
  let closePreview: ClosePreview | null = null;
  try {
    if (entire) closePreview = previewCloseAll(st, a.mark, nowSec);
    else preview = previewReduce(st, sizeUsdDelta, a.mark, nowSec);
  } catch (e) {
    throw new Error(`Cannot close this part: ${(e as Error).message}`);
  }
  const bal = await rpc<{ value: number }>("getBalance", [a.wallet, { commitment: "confirmed" }], o);
  const lamports = BigInt(bal.value);
  if (lamports < REDUCE_SOL_RESERVE_LAMPORTS)
    throw new Error(`Not enough SOL: need ${formatUnits(REDUCE_SOL_RESERVE_LAMPORTS, 9)} SOL for refundable rent and fees, have ${formatUnits(lamports, 9)}`);

  const bh = await rpc<{ value: { blockhash: string; lastValidBlockHeight: number } }>("getLatestBlockhash", [{ commitment: "confirmed" }], o);
  const priceSlippage = reduceSlippageBound(fresh.ref.side, a.mark, a.slippage);
  const { tx } = buildReduceTx({ position: fresh.ref, desiredMint, sizeUsdDelta, entire, priceSlippage, counter: randomCounter(), recentBlockhash: bh.value.blockhash });
  const bytes = tx.serialize();
  // Band: the bound must sit between the mark and the largest allowed price move on the protective side.
  const lo = reduceSlippageBound(fresh.ref.side, a.mark, fresh.ref.side === "long" ? REDUCE_SLIPPAGE_MAX : 0);
  const hi = reduceSlippageBound(fresh.ref.side, a.mark, fresh.ref.side === "long" ? 0 : REDUCE_SLIPPAGE_MAX);
  const intent: ReduceIntent = {
    wallet: a.wallet, position: fresh.ref, desiredMint, entire, sizeUsdDelta, sizeUsdBefore: fresh.core.sizeUsd, slippage: { min: lo < hi ? lo : hi, max: lo < hi ? hi : lo },
  };
  const guard = assertReduceIntent(bytes, intent);
  const base64 = bytesToB64(bytes);
  const sim = await simulate(base64, guard, o);
  return {
    fresh,
    prepared: {
      tx, base64, guard, intent, blockhash: bh.value.blockhash, lastValidBlockHeight: bh.value.lastValidBlockHeight, sim, preview, closePreview, usdc: !!a.usdc,
      sizeUsdBefore: fresh.core.sizeUsd, slippage: a.slippage, preparedAt: Date.now(),
    },
  };
}

/** Signed bytes must carry the guarded message byte for byte; the guard runs again on the signed transaction. */
export function verifySignedReduce(signed: Uint8Array, guardedMessage: Uint8Array, intent: ReduceIntent) {
  return verifySignedBytes(signed, guardedMessage, (b) => assertReduceIntent(b, intent));
}

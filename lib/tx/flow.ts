// Add-collateral flow helpers (browser): fresh reads, preview, build -> guard -> simulate, and tracking after the user
// signs in their own wallet. Nothing here signs; the only signature request is wallet.signTransaction in the UI, and
// only for bytes that passed assertOnlyExpectedInstructions and a successful simulation. The signed bytes are then
// checked again (packages/core/src/tx/signed.ts: byte-identical message + guard) and broadcast by sendSigned below.
import { POSITION_OFFSETS, decodeCustody, decodePosition, type Custody, type PositionCore } from "@kroklabs/core/jupiter/layout";
import { getMultipleAccounts, rpc, RpcError, type RpcOptions } from "../rpc/client";
import { liquidationPrice } from "@kroklabs/core/risk-core/jupiterMath";
import { b64ToBytes } from "@kroklabs/core/jupiter/bytes";
import { buildAddCollateralTx, ataAddress, randomCounter, slippageBound, type PositionRef } from "@kroklabs/core/tx/build";
import { assertOnlyExpectedInstructions, type GuardResult, type Intent } from "@kroklabs/core/tx/guard";
import { bytesToB64 } from "@kroklabs/core/tx/wire";
import { classify, initialFacts, isTerminal, withAccountRead, type Facts, type PostSignState, type SigObs } from "./status";
import { clearPending, savePending, type PendingRequest } from "./pending";
import { SLIPPAGE_FRACTION, SOL_RESERVE_LAMPORTS, USDC_MINT, USDT_MINT, WSOL_MINT } from "@kroklabs/core/tx/constants";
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
  /** Position collateralUsd (x1e6) from the same fresh read the transaction was built from. */
  collateralUsdBefore: bigint;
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
  return { fresh, prepared: { tx, base64, guard, intent, blockhash: bh.value.blockhash, lastValidBlockHeight: bh.value.lastValidBlockHeight, sim, balances: { lamports, token: tok }, collateralUsdBefore: fresh.core.collateralUsd, preparedAt: Date.now() } };
}

export async function simulate(base64: string, guard: Pick<GuardResult, "cuLimit" | "cuPrice">, o: RpcOptions = {}): Promise<SimResult> {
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
 * Broadcasts a signed, re-verified transaction (packages/core/src/tx/signed.ts) through our RPC path with preflight on. Returns the
 * signature the node reports. Throws RpcError when the node refuses (preflight failure: nothing was broadcast) or
 * when the request did not get an answer (status unknown: the caller must track the signature, not retry).
 */
export async function sendSigned(base64: string, o: RpcOptions = {}): Promise<string> {
  return rpc<string>("sendTransaction", [base64, { encoding: "base64", skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 5 }], { ...o, retries: o.retries ?? 1 });
}

// ---- after signing ------------------------------------------------------------------------------------------------
const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((res, rej) => {
    if (signal?.aborted) return rej(new Error("aborted"));
    const t = setTimeout(res, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), rej(new Error("aborted"))), { once: true });
  });

/** Maps a sendTransaction failure: a JSON-RPC error = the node refused it (preflight); anything else = no answer. */
export function sendOutcome(e: unknown): Facts["send"] {
  if (e instanceof RpcError && e.code !== undefined) return { refused: e.message.replace(/^sendTransaction: /, "").slice(0, 300) };
  return "no-answer";
}

export interface ChainReader {
  sigStatus(signature: string): Promise<SigObs>;
  finalizedHeight(): Promise<number>;
  /** `field`: the position field tracked (collateralUsd for an add, sizeUsd for a reduce). */
  accounts(position: string, request: string, minContextSlot: number, field?: TrackedField): Promise<{ contextSlot: number; value: bigint | null; requestExists: boolean }>;
}

export type TrackedField = "collateralUsd" | "sizeUsd";
/** What a stored request tracks: an add raises collateralUsd, a reduce lowers sizeUsd. */
export const trackOf = (rec: Pick<PendingRequest, "kind" | "entire">): { field: TrackedField; direction: "up" | "down"; toZero: boolean } =>
  rec.kind === "reduce" ? { field: "sizeUsd", direction: "down", toZero: !!rec.entire } : { field: "collateralUsd", direction: "up", toZero: false };

export const rpcReader = (o: RpcOptions = {}): ChainReader => ({
  async sigStatus(signature) {
    const r = await rpc<{ value: ({ err: unknown; confirmationStatus?: string; slot: number } | null)[] }>("getSignatureStatuses", [[signature], { searchTransactionHistory: true }], o);
    const v = r.value?.[0];
    if (!v) return { found: false };
    const st = v.confirmationStatus === "finalized" || v.confirmationStatus === "confirmed" ? v.confirmationStatus : "processed";
    return { found: true, err: v.err ?? null, status: st, slot: v.slot };
  },
  async finalizedHeight() {
    return rpc<number>("getBlockHeight", [{ commitment: "finalized" }], o);
  },
  async accounts(position, request, minContextSlot, field = "collateralUsd") {
    const r = await rpc<{ context: { slot: number }; value: ({ data: [string, string] } | null)[] }>(
      "getMultipleAccounts",
      [[position, request], { encoding: "base64", commitment: "confirmed", minContextSlot }],
      o,
    );
    const pos = r.value[0] ? b64ToBytes(r.value[0].data[0]) : null;
    const value = pos ? new DataView(pos.buffer, pos.byteOffset, pos.byteLength).getBigUint64(POSITION_OFFSETS[field], true) : null;
    return { contextSlot: r.context.slot, value, requestExists: r.value[1] !== null };
  },
});

/** One poll: reads what is needed for the current facts. Never throws (a failed read sets readFailed). */
export async function pollOnce(f: Facts, rec: Pick<PendingRequest, "signature" | "position" | "positionRequest" | "kind">, r: ChainReader): Promise<Facts> {
  let next: Facts = { ...f, readFailed: false };
  try {
    next.sig = await r.sigStatus(rec.signature);
  } catch {
    return { ...next, readFailed: true };
  }
  const sig = next.sig;
  try {
    if (!sig.found || sig.status === "processed") next.finalizedHeight = await r.finalizedHeight();
    else if (!sig.err) next = withAccountRead(next, await r.accounts(rec.position, rec.positionRequest, sig.slot, trackOf(rec).field));
  } catch {
    next.readFailed = true;
  }
  return next;
}

/**
 * Watches a signed request until a terminal state (or `signal` aborts). `send` = the broadcast in flight (omit when
 * resuming a stored record: the broadcast outcome is then unknown and only chain data decides). Keeps the stored
 * pending record in sync and removes it on a terminal state.
 */
export async function watchRequest(a: {
  rec: PendingRequest;
  send?: Promise<unknown>;
  onState: (s: PostSignState) => void;
  signal?: AbortSignal;
  reader?: ChainReader;
  pollMs?: (elapsedMs: number) => number;
  store?: { save: (r: PendingRequest) => void; clear: (position: string) => void };
}): Promise<PostSignState> {
  const reader = a.reader ?? rpcReader({ signal: a.signal, retries: 1 });
  const kind = a.rec.kind;
  const store = a.store ?? { save: (r: PendingRequest) => void savePending(r), clear: (p: string) => clearPending(p, undefined, kind) };
  let sendRes: Facts["send"] = a.send ? "pending" : "no-answer";
  a.send?.then(
    () => (sendRes = "accepted"),
    (e) => (sendRes = sendOutcome(e)),
  );
  const tr = trackOf(a.rec);
  let facts = initialFacts(a.rec.lastValidBlockHeight, BigInt(a.rec.collateralBefore), sendRes, tr.direction, tr.toZero);
  const t0 = Date.now();
  let state = classify(facts);
  if (a.send) a.onState(state); // a resumed record shows nothing until the first chain read
  for (;;) {
    if (a.send && sendRes === "pending") await Promise.race([a.send.catch(() => {}), sleep(1500, a.signal)]);
    facts = { ...(await pollOnce(facts, a.rec, reader)), send: sendRes };
    state = classify(facts);
    a.onState(state);
    if (isTerminal(state)) {
      store.clear(a.rec.position);
      return state;
    }
    if (a.rec.last !== state.k) store.save({ ...a.rec, last: state.k });
    a.rec = { ...a.rec, last: state.k };
    const elapsed = Date.now() - t0;
    await sleep(a.pollMs ? a.pollMs(elapsed) : elapsed < 120_000 ? 2000 : 6000, a.signal);
  }
}

export const b64 = b64ToBytes;

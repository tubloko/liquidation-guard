// The guard (docs/hyperliquid-actions.md "Guard"): the same trust model as the Solana sheets (src/tx/guard.ts,
// src/tx/signed.ts), for Hyperliquid's signed JSON actions.
//   1. Before the wallet is asked: the action object is checked field by field against the user's intent, independently
//      of the builder (type, asset, side, reduce-only, IOC, size within the position, price within the bound of the
//      mark, amount, no builder fee, no extra fields), and the typed data shown is derived from that exact object.
//   2. After the wallet signs: the digest is recomputed from the action we showed, and the signature must recover to
//      the connected account, which must own the position. A wallet that signed anything else (another payload,
//      another account) recovers a different address, and nothing is sent. Only the checked object is POSTed.
import { actionHash, l1TypedData, recoverAddress, splitSignature, typedDataDigest, typedDataJson, userTypedData, type Signature, type TypedData } from "./sign.ts";
import { asPackable, CLASS_TRANSFER_FIELDS, CLASS_TRANSFER_TYPE, MAX_PERP_DECIMALS, type ClassTransferAction, type HlAction, type IsolatedMarginAction, type L1Action, type OrderAction } from "./build.ts";
import { MAX_BOUND } from "./math.ts";
import type { Side } from "../../risk-core/types.ts";

export class HlRejected extends Error {}
const fail = (m: string): never => {
  throw new HlRejected(m);
};

export type Intent =
  | { kind: "reduce"; owner: string; asset: number; positionSide: Side; positionSize: number; mark: number; szDecimals: number; size: number; bound: number }
  | { kind: "addIsolated"; owner: string; asset: number; margin: "cross" | "isolated"; usd: number }
  | { kind: "toPerp"; owner: string; usd: number; chainIdHex: string; mainnet: boolean };

const keysAre = (o: object, keys: string[], what: string) => {
  const k = Object.keys(o);
  if (k.length !== keys.length || k.some((x, i) => x !== keys[i])) fail(`${what}: unexpected fields (${k.join(", ")})`);
};
const decimals = (s: string) => (s.includes(".") ? s.split(".")[1].length : 0);
const DEC = /^(0|[1-9]\d*)(\.\d*[1-9])?$/;

function checkReduce(i: Extract<Intent, { kind: "reduce" }>, a: OrderAction) {
  keysAre(a, ["type", "orders", "grouping"], "order");
  if (a.type !== "order" || a.grouping !== "na") fail("not a plain order");
  if (!Array.isArray(a.orders) || a.orders.length !== 1) fail("exactly one order expected");
  const o = a.orders[0];
  keysAre(o, ["a", "b", "p", "s", "r", "t"], "order");
  if (o.a !== i.asset) fail(`asset ${o.a} is not the position's market (${i.asset})`);
  if (o.b !== (i.positionSide === "short")) fail("order side does not close the position");
  if (o.r !== true) fail("order is not reduce-only");
  keysAre(o.t, ["limit"], "order type");
  keysAre(o.t.limit, ["tif"], "order type");
  if (o.t.limit.tif !== "Ioc") fail("order is not immediate-or-cancel");
  if (!DEC.test(o.s) || !DEC.test(o.p)) fail("size or price is not a plain decimal");
  const sz = Number(o.s), px = Number(o.p);
  if (!(sz > 0)) fail("size must be above 0");
  if (decimals(o.s) > i.szDecimals) fail("size has more decimals than the market allows");
  if (sz > i.positionSize * (1 + 1e-9)) fail("size is larger than the position");
  if (Math.abs(sz - i.size) > 10 ** -i.szDecimals * 1.0001) fail("size does not match what you chose");
  if (decimals(o.p) > MAX_PERP_DECIMALS - i.szDecimals) fail("price has too many decimals");
  const bound = Math.min(i.bound, MAX_BOUND);
  // The bound may round by one tick (5 significant figures); never past the mark, never beyond the bound + 0.05%.
  const lo = i.positionSide === "long" ? i.mark * (1 - bound - 0.0005) : i.mark;
  const hi = i.positionSide === "long" ? i.mark : i.mark * (1 + bound + 0.0005);
  if (px < lo || px > hi) fail(`price ${o.p} is outside the ${(bound * 100).toFixed(1)}% bound around the mark`);
}

function checkIsolated(i: Extract<Intent, { kind: "addIsolated" }>, a: IsolatedMarginAction) {
  keysAre(a, ["type", "asset", "isBuy", "ntli"], "updateIsolatedMargin");
  if (i.margin !== "isolated") fail("only an isolated position takes margin this way");
  if (a.asset !== i.asset) fail("asset is not the position's market");
  if (a.isBuy !== true) fail("isBuy must be true");
  if (!Number.isSafeInteger(a.ntli) || a.ntli <= 0) fail("amount must be above 0 (adding, never removing)");
  if (Math.abs(a.ntli - Math.floor(i.usd * 1e6 + 1e-6)) > 1) fail("amount does not match what you entered");
}

function checkTransfer(i: Extract<Intent, { kind: "toPerp" }>, a: ClassTransferAction, nonce: number) {
  keysAre(a, ["type", "signatureChainId", "hyperliquidChain", "amount", "toPerp", "nonce"], "usdClassTransfer");
  if (a.toPerp !== true) fail("transfer must go from spot to perps");
  if (a.hyperliquidChain !== (i.mainnet ? "Mainnet" : "Testnet")) fail("wrong Hyperliquid chain");
  if (a.signatureChainId !== i.chainIdHex) fail("signature chain is not the wallet's chain");
  if (!DEC.test(a.amount) || decimals(a.amount) > 6 || Math.abs(Number(a.amount) - i.usd) > 1e-6) fail("amount does not match what you entered");
  if (!(Number(a.amount) > 0)) fail("amount must be above 0");
  if (a.nonce !== nonce) fail("nonce mismatch");
}

/** Throws HlRejected unless `action` is exactly what `intent` asks for. */
export function checkAction(intent: Intent, action: HlAction, nonce: number): void {
  if (!/^0x[0-9a-f]{40}$/.test(intent.owner)) fail("owner is not a lowercase EVM address");
  if (intent.kind === "reduce") return action.type === "order" ? checkReduce(intent, action) : fail("expected an order");
  if (intent.kind === "addIsolated") return action.type === "updateIsolatedMargin" ? checkIsolated(intent, action) : fail("expected updateIsolatedMargin");
  return action.type === "usdClassTransfer" ? checkTransfer(intent, action, nonce) : fail("expected usdClassTransfer");
}

export interface Prepared {
  intent: Intent;
  action: HlAction;
  nonce: number;
  /** L1 actions only: Hyperliquid refuses the action after this time (ms). */
  expiresAfter: number | null;
  mainnet: boolean;
  /** Exactly what the wallet is asked to sign, and its JSON (shown in "What you sign"). */
  typed: TypedData;
  typedJson: string;
  /** The action as shown, JSON. */
  actionJson: string;
  preparedAt: number;
}

const typedFor = (action: HlAction, nonce: number, expiresAfter: number | null, mainnet: boolean): TypedData =>
  action.type === "usdClassTransfer"
    ? userTypedData(CLASS_TRANSFER_TYPE, CLASS_TRANSFER_FIELDS, action as unknown as Record<string, unknown> & { signatureChainId: string })
    : l1TypedData(actionHash(asPackable(action as L1Action), nonce, null, expiresAfter), mainnet);

/** Guard + the typed data to show and sign. The action is frozen: what is shown is what is signed and sent. */
export function prepare(intent: Intent, action: HlAction, o: { nonce: number; expiresAfter: number | null; mainnet: boolean; now?: number }): Prepared {
  if (action.type === "usdClassTransfer" && o.expiresAfter !== null) fail("transfers do not take an expiry");
  checkAction(intent, action, o.nonce);
  const frozen = deepFreeze(structuredClone(action));
  const typed = typedFor(frozen, o.nonce, o.expiresAfter, o.mainnet);
  return { intent, action: frozen, nonce: o.nonce, expiresAfter: o.expiresAfter, mainnet: o.mainnet, typed, typedJson: typedDataJson(typed), actionJson: JSON.stringify(frozen), preparedAt: o.now ?? Date.now() };
}

export class SignatureMismatch extends Error {
  constructor(readonly recovered: string | null, readonly expected: string) {
    super(
      recovered === null
        ? "The wallet's signature is not valid for the action shown. Nothing was sent."
        : `The wallet signed as ${recovered.slice(0, 6)}…${recovered.slice(-4)}, not as the position's owner, or signed a different payload. Nothing was sent.`,
    );
  }
}

export interface Verified {
  signature: Signature;
  /** The exact JSON POSTed to /exchange. */
  body: string;
}

/**
 * After the wallet returns `sigHex` (65 bytes): recompute the typed data from the shown action, check it equals what was
 * shown, re-run the action guard, and require the signature to recover to the owner (or, only on the one-time key path,
 * to the key the owner just approved: src/hyperliquid/act/agent.ts). Returns the request body.
 */
export function verifySigned(p: Prepared, sigHex: string, connected: string, signer: string = p.intent.owner): Verified {
  if (connected.toLowerCase() !== p.intent.owner) fail("the connected wallet does not own this position");
  if (JSON.stringify(p.action) !== p.actionJson) fail("the action changed after it was shown");
  checkAction(p.intent, p.action, p.nonce);
  const typed = typedFor(p.action, p.nonce, p.expiresAfter, p.mainnet);
  if (typedDataJson(typed) !== p.typedJson) fail("the signed data differs from what was shown");
  const signature = splitSignature(sigHex);
  const who = recoverAddress(typedDataDigest(typed), signature);
  if (who !== signer.toLowerCase()) throw new SignatureMismatch(who, signer.toLowerCase());
  const body: Record<string, unknown> = { action: p.action, nonce: p.nonce, signature };
  if (p.action.type !== "usdClassTransfer") {
    body.vaultAddress = null;
    if (p.expiresAfter !== null) body.expiresAfter = p.expiresAfter;
  }
  return { signature, body: JSON.stringify(body) };
}

function deepFreeze<T>(x: T): T {
  if (x && typeof x === "object") {
    for (const v of Object.values(x)) deepFreeze(v);
    Object.freeze(x);
  }
  return x;
}

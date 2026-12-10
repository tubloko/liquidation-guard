// Hyperliquid action objects, built from the user's intent (docs/hyperliquid-actions.md "Actions"). Field ORDER is part
// of the signed hash (msgpack keeps insertion order), so every object here is written in the official SDK's order.
//   reduce      order: one reduce-only IOC limit order on the opposite side, price bound from the mark ("market-like")
//   addIsolated updateIsolatedMargin: USD with 6 decimals (ntli), isBuy true (no effect until hedge mode, docs)
//   toPerp      usdClassTransfer: spot USDC → perps (user-signed; standard accounts only)
// No builder fee, no cloid, no vault/sub-account: the account signs for itself.
import type { Packable } from "./msgpack.ts";

/** Perps: at most 6 − szDecimals decimals and 5 significant figures (integer prices always allowed). Docs: tick and lot size. */
export const MAX_PERP_DECIMALS = 6;

/** Decimal string without exponent or trailing zeros ("0.0147", "100", "1670.1"). */
export function decimalString(x: number, decimals: number): string {
  if (!Number.isFinite(x) || x < 0) throw new Error("bad number");
  const s = x.toFixed(decimals);
  return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
}

/** A valid Hyperliquid perp price: 5 significant figures, then at most 6 − szDecimals decimals (as the SDK rounds). */
export function priceWire(px: number, szDecimals: number): string {
  if (!(px > 0) || !Number.isFinite(px)) throw new Error("bad price");
  const sig = Number(px.toPrecision(5));
  const decimals = Math.max(0, MAX_PERP_DECIMALS - szDecimals);
  return decimalString(Number(sig.toFixed(decimals)), decimals);
}

/** Size rounded DOWN to the market's lot (szDecimals): never more than asked. */
export function sizeWire(sz: number, szDecimals: number): string {
  if (!(sz >= 0) || !Number.isFinite(sz)) throw new Error("bad size");
  const f = 10 ** szDecimals;
  return decimalString(Math.floor(sz * f + 1e-9) / f, szDecimals);
}

/** USD to the 6-decimal integer Hyperliquid's margin actions take (1 USD = 1,000,000), rounded down. */
export const usdToNtli = (usd: number): number => {
  if (!(usd > 0) || !Number.isFinite(usd)) throw new Error("bad amount");
  return Math.floor(usd * 1e6 + 1e-6);
};

/** Asset id: the index in the perp dex's universe; a HIP-3 dex adds 100000 + 10000 x its perpDexs index (SDK info.py). */
export const assetId = (index: number, dexIndex: number): number => (dexIndex > 0 ? 100_000 + dexIndex * 10_000 + index : index);

export interface OrderWire { a: number; b: boolean; p: string; s: string; r: boolean; t: { limit: { tif: "Ioc" } } }
export interface OrderAction { type: "order"; orders: [OrderWire]; grouping: "na" }
export interface IsolatedMarginAction { type: "updateIsolatedMargin"; asset: number; isBuy: true; ntli: number }
export interface ClassTransferAction { type: "usdClassTransfer"; signatureChainId: string; hyperliquidChain: "Mainnet" | "Testnet"; amount: string; toPerp: true; nonce: number }
export type L1Action = OrderAction | IsolatedMarginAction;
export type HlAction = L1Action | ClassTransferAction;

/** Reduce-only IOC order closing `size` of a position (long → sell, short → buy) at no worse than `price`. */
export const reduceOrder = (o: { asset: number; positionSide: "long" | "short"; price: string; size: string }): OrderAction => ({
  type: "order",
  orders: [{ a: o.asset, b: o.positionSide === "short", p: o.price, s: o.size, r: true, t: { limit: { tif: "Ioc" } } }],
  grouping: "na",
});

export const addIsolatedMargin = (asset: number, usd: number): IsolatedMarginAction => ({ type: "updateIsolatedMargin", asset, isBuy: true, ntli: usdToNtli(usd) });

/** EIP-712 fields of usdClassTransfer (SDK USD_CLASS_TRANSFER_SIGN_TYPES). */
export const CLASS_TRANSFER_FIELDS = [
  { name: "hyperliquidChain", type: "string" },
  { name: "amount", type: "string" },
  { name: "toPerp", type: "bool" },
  { name: "nonce", type: "uint64" },
];
export const CLASS_TRANSFER_TYPE = "HyperliquidTransaction:UsdClassTransfer";

/** Spot → perps USDC. `chainIdHex` is the wallet's own chain (wallets sign typed data only for their active chain). */
export const toPerpTransfer = (usd: number, chainIdHex: string, mainnet: boolean, nonce: number): ClassTransferAction => ({
  type: "usdClassTransfer",
  signatureChainId: chainIdHex,
  hyperliquidChain: mainnet ? "Mainnet" : "Testnet",
  amount: decimalString(Math.floor(usd * 1e6 + 1e-6) / 1e6, 6),
  toPerp: true,
  nonce,
});

export const asPackable = (a: L1Action): Packable => a as unknown as Packable;

let lastNonce = 0;
/** Milliseconds, strictly increasing within this tab (Hyperliquid keeps the 100 highest nonces per signer). */
export function nextNonce(now = Date.now()): number {
  lastNonce = Math.max(now, lastNonce + 1);
  return lastNonce;
}

// Jupiter Perps `createIncreasePositionMarketRequest` instruction data. No Anchor at runtime.
// Layout (IDL v0.1.0, Borsh; byte parity with Anchor 0.29 and with mainnet txs checked in spike SP2):
//   [0..8) discriminator b855c71869ab9c38 | u64 sizeUsdDelta | u64 collateralTokenDelta | u8 side (1 long, 2 short)
//   | u64 priceSlippage | Option<u64> jupiterMinimumOut | u64 counter        (42 bytes with None)
import { CREATE_DECREASE_MARKET_REQUEST_DISC, CREATE_INCREASE_MARKET_REQUEST_DISC } from "./constants.ts";

export type Side = "long" | "short";
export interface IncreaseMarketRequestParams {
  sizeUsdDelta: bigint;
  collateralTokenDelta: bigint;
  side: Side;
  priceSlippage: bigint;
  jupiterMinimumOut: bigint | null;
  counter: bigint;
}

const U64_MAX = (1n << 64n) - 1n;
function u64(view: DataView, off: number, v: bigint, name: string): number {
  if (typeof v !== "bigint" || v < 0n || v > U64_MAX) throw new RangeError(`${name} out of u64 range`);
  view.setBigUint64(off, v, true);
  return off + 8;
}

export function encodeCreateIncreasePositionMarketRequest(p: IncreaseMarketRequestParams): Uint8Array {
  const len = 8 + 8 + 8 + 1 + 8 + (p.jupiterMinimumOut === null ? 1 : 9) + 8;
  const out = new Uint8Array(len);
  const view = new DataView(out.buffer);
  out.set(CREATE_INCREASE_MARKET_REQUEST_DISC, 0);
  let o = 8;
  o = u64(view, o, p.sizeUsdDelta, "sizeUsdDelta");
  o = u64(view, o, p.collateralTokenDelta, "collateralTokenDelta");
  if (p.side !== "long" && p.side !== "short") throw new Error("side must be long|short");
  out[o++] = p.side === "long" ? 1 : 2;
  o = u64(view, o, p.priceSlippage, "priceSlippage");
  if (p.jupiterMinimumOut === null) out[o++] = 0;
  else {
    out[o++] = 1;
    o = u64(view, o, p.jupiterMinimumOut, "jupiterMinimumOut");
  }
  o = u64(view, o, p.counter, "counter");
  if (o !== len) throw new Error("encoder length mismatch");
  return out;
}

export function decodeCreateIncreasePositionMarketRequest(data: Uint8Array): IncreaseMarketRequestParams {
  if (data.length < 42) throw new Error("instruction data too short");
  for (let i = 0; i < 8; i++) if (data[i] !== CREATE_INCREASE_MARKET_REQUEST_DISC[i]) throw new Error("wrong discriminator");
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let o = 8;
  const rd = () => {
    const v = view.getBigUint64(o, true);
    o += 8;
    return v;
  };
  const sizeUsdDelta = rd();
  const collateralTokenDelta = rd();
  const s = data[o++];
  if (s !== 1 && s !== 2) throw new Error("bad side " + s);
  const priceSlippage = rd();
  const tag = data[o++];
  let jupiterMinimumOut: bigint | null;
  if (tag === 0) jupiterMinimumOut = null;
  else if (tag === 1) jupiterMinimumOut = rd();
  else throw new Error("bad option tag");
  if (o + 8 > data.length) throw new Error("instruction data too short");
  const counter = rd();
  if (o !== data.length) throw new Error(`trailing bytes: ${data.length - o}`);
  return { sizeUsdDelta, collateralTokenDelta, side: s === 1 ? "long" : "short", priceSlippage, jupiterMinimumOut, counter };
}

// ---- createDecreasePositionMarketRequest (on-chain IDL, read 2026-12-10; byte parity with 21 mainnet requests and the
// perps-api builder, docs/jupiter-partial-close.md):
//   [0..8) discriminator 4ac6c356c163014f | u64 collateralUsdDelta | u64 sizeUsdDelta | u64 priceSlippage
//   | Option<u64> jupiterMinimumOut | Option<bool> entirePosition | u64 counter      (42 bytes with None, None)
export interface DecreaseMarketRequestParams {
  collateralUsdDelta: bigint;
  sizeUsdDelta: bigint;
  priceSlippage: bigint;
  jupiterMinimumOut: bigint | null;
  entirePosition: boolean | null;
  counter: bigint;
}

export function encodeCreateDecreasePositionMarketRequest(p: DecreaseMarketRequestParams): Uint8Array {
  const len = 8 + 8 + 8 + 8 + (p.jupiterMinimumOut === null ? 1 : 9) + (p.entirePosition === null ? 1 : 2) + 8;
  const out = new Uint8Array(len);
  const view = new DataView(out.buffer);
  out.set(CREATE_DECREASE_MARKET_REQUEST_DISC, 0);
  let o = 8;
  o = u64(view, o, p.collateralUsdDelta, "collateralUsdDelta");
  o = u64(view, o, p.sizeUsdDelta, "sizeUsdDelta");
  o = u64(view, o, p.priceSlippage, "priceSlippage");
  if (p.jupiterMinimumOut === null) out[o++] = 0;
  else {
    out[o++] = 1;
    o = u64(view, o, p.jupiterMinimumOut, "jupiterMinimumOut");
  }
  if (p.entirePosition === null) out[o++] = 0;
  else {
    out[o++] = 1;
    out[o++] = p.entirePosition ? 1 : 0;
  }
  o = u64(view, o, p.counter, "counter");
  if (o !== len) throw new Error("encoder length mismatch");
  return out;
}

export function decodeCreateDecreasePositionMarketRequest(data: Uint8Array): DecreaseMarketRequestParams {
  if (data.length < 42) throw new Error("instruction data too short");
  for (let i = 0; i < 8; i++) if (data[i] !== CREATE_DECREASE_MARKET_REQUEST_DISC[i]) throw new Error("wrong discriminator");
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let o = 8;
  const rd = () => {
    if (o + 8 > data.length) throw new Error("instruction data too short");
    const v = view.getBigUint64(o, true);
    o += 8;
    return v;
  };
  const byte = () => {
    if (o >= data.length) throw new Error("instruction data too short");
    return data[o++];
  };
  const collateralUsdDelta = rd();
  const sizeUsdDelta = rd();
  const priceSlippage = rd();
  let tag = byte();
  let jupiterMinimumOut: bigint | null;
  if (tag === 0) jupiterMinimumOut = null;
  else if (tag === 1) jupiterMinimumOut = rd();
  else throw new Error("bad option tag");
  tag = byte();
  let entirePosition: boolean | null;
  if (tag === 0) entirePosition = null;
  else if (tag === 1) {
    const b = byte();
    if (b > 1) throw new Error("bad bool");
    entirePosition = b === 1;
  } else throw new Error("bad option tag");
  const counter = rd();
  if (o !== data.length) throw new Error(`trailing bytes: ${data.length - o}`);
  return { collateralUsdDelta, sizeUsdDelta, priceSlippage, jupiterMinimumOut, entirePosition, counter };
}

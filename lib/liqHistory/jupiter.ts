// Jupiter Perps liquidations: the program's `LiquidateFullPositionEvent`, emitted as an Anchor event CPI (an inner
// instruction of the Perps program whose data is the event tag + event discriminator + the Borsh fields). Layout from
// the program IDL (fields in order; docs/liq-history.md). Penalty = `liquidationFeeUsd`: the collateral left after the
// loss and the close / funding fees, kept by the program (24 / 24 events of 2026-12-09: collateral = loss + fees +
// liquidation fee exactly, nothing returned; docs/liq-cost.md).
import { CUSTODIES, PERPS_PROGRAM_ID } from "@kroklabs/core/jupiter/constants";
import { b58encode } from "@kroklabs/core/tx/base58";
import { Bytes, EVENT_IX_TAG, hexBytes, instructions, startsWith, type TxJson } from "./txjson";
import type { LiqEvent } from "./types";

/** sha256("event:LiquidateFullPositionEvent")[..8] */
export const LIQ_EVENT_DISC = hexBytes("806547a880485654");
const PREFIX = new Uint8Array([...EVENT_IX_TAG, ...LIQ_EVENT_DISC]);
export const LIQ_EVENT_LEN = 362;
const SYMBOL_OF = new Map<string, string>(Object.entries(CUSTODIES).map(([sym, k]) => [k, sym]));
const USD = 1e6;

export interface JupiterLiqRaw {
  positionKey: string;
  owner: string;
  side: "long" | "short";
  custody: string;
  sizeUsd: number;
  hasProfit: boolean;
  pnlDelta: number;
  transferAmountUsd: number;
  price: number;
  feeUsd: number;
  liquidationFeeUsd: number;
  originalCollateralUsd: number;
  entryPrice: number;
}

export function decodeJupiterEvent(d: Uint8Array): JupiterLiqRaw | null {
  if (d.length < LIQ_EVENT_LEN || !startsWith(d, PREFIX)) return null;
  const r = new Bytes(d);
  const key = (o: number) => b58encode(d.subarray(o, o + 32));
  const usd = (o: number) => Number(r.u64(o)) / USD;
  return {
    positionKey: key(16),
    side: r.u8(48) === 1 ? "long" : "short",
    custody: key(49),
    sizeUsd: usd(177),
    hasProfit: r.u8(185) === 1,
    pnlDelta: usd(186),
    owner: key(194),
    transferAmountUsd: usd(258),
    price: usd(274),
    feeUsd: usd(282),
    liquidationFeeUsd: usd(290),
    originalCollateralUsd: usd(330),
    entryPrice: usd(354),
  };
}

export function jupiterLiquidations(tx: TxJson, sig?: string): LiqEvent[] {
  if (!tx.meta || tx.meta.err) return [];
  const out: LiqEvent[] = [];
  for (const ix of instructions(tx)) {
    if (ix.program !== PERPS_PROGRAM_ID || !ix.inner) continue;
    const e = decodeJupiterEvent(ix.data);
    if (!e) continue;
    const move = e.entryPrice > 0 ? (e.price - e.entryPrice) / e.entryPrice : null;
    out.push({
      venue: "jupiter",
      time: tx.blockTime ?? 0,
      market: SYMBOL_OF.get(e.custody) ?? "?",
      side: e.side,
      sizeUsd: e.sizeUsd,
      penaltyUsd: e.liquidationFeeUsd,
      move,
      price: e.price,
      kind: "full",
      source: "event",
      how: "Liquidation fee in the program's event",
      account: e.positionKey,
      tx: sig ?? tx.transaction.signatures[0],
    });
  }
  return out;
}

// De-identification of recorded borrower bytes for the decoder test fixtures (scripts/record-lending-fixtures.ts).
// Pure; test/lending.test.ts checks the fixtures against it. Not used by the app or the collector.
//
// Each borrower slice is rebuilt from the fields its decoder reads, all other bytes zero (market values, timestamps,
// emissions, tags, position mint, Jupiter Lend vaultId / nftId). Balances are multiplied by one factor (`Scale`):
// every leg of a position scales together, so liquidation prices, LTVs and A/L are unchanged.
import { b58encode } from "@kroklabs/core/tx/base58";

/** Balance multiplier num / den (exact integer arithmetic on the raw fields). */
export interface Scale { num: bigint; den: bigint }

const getU = (b: Uint8Array, o: number, n: number): bigint => {
  let v = 0n;
  for (let i = n - 1; i >= 0; i--) v = (v << 8n) | BigInt(b[o + i]);
  return v;
};
const putU = (b: Uint8Array, o: number, n: number, v: bigint) => {
  let x = BigInt.asUintN(n * 8, v);
  for (let i = 0; i < n; i++) {
    b[o + i] = Number(x & 0xffn);
    x >>= 8n;
  }
};
const isZero = (b: Uint8Array, o: number, n: number) => b.subarray(o, o + n).every((x) => x === 0);
const scaled = (v: bigint, s: Scale) => (v * s.num) / s.den;

/** Rounded ratios for protocol references in fixtures. */
export const r3 = (x: number) => Math.round(x * 1000) / 1000;
export const sig4 = (x: number) => Number(x.toPrecision(4));

// ---- Kamino obligation slice (bytes 96..2286 of the account; offsets below are relative to the slice) -------------
export const KAMINO_SLICE = {
  length: 2190,
  deposit: { at: 0, size: 136, n: 8 }, // reserve @0, deposited ctokens u64 @32
  borrow: { at: 1112, size: 200, n: 5 }, // reserve @0, cumulative borrow rate u256 @32, borrowed amount sf u128 @88
  elevationGroup: 2189,
} as const;
/** Reserve.liquidity.cumulative_borrow_rate_bsf (u256) in the reserve account. */
const RESERVE_CUM_RATE = 296;

/**
 * Rebuilt obligation slice. Borrows: the amount owed now (borrowed_sf x reserve rate / obligation rate) is scaled and
 * re-stored against a synthetic obligation rate of reserve rate x 1000 / 1001, so the decoder's interest-accrual path
 * is still exercised while the real last-refresh rate (a timing hint) is not kept.
 */
export function scrubKaminoObligation(slice: Uint8Array, reserveBytes: (reserve: string) => Uint8Array | undefined, s: Scale, b58: (b: Uint8Array) => string = b58encode): Uint8Array {
  if (slice.length !== KAMINO_SLICE.length) throw new Error("kamino slice: wrong length");
  const out = new Uint8Array(KAMINO_SLICE.length);
  const D = KAMINO_SLICE.deposit;
  for (let k = 0; k < D.n; k++) {
    const o = D.at + k * D.size;
    if (isZero(slice, o, 32)) continue;
    out.set(slice.subarray(o, o + 32), o);
    putU(out, o + 32, 8, scaled(getU(slice, o + 32, 8), s));
  }
  const B = KAMINO_SLICE.borrow;
  for (let k = 0; k < B.n; k++) {
    const o = B.at + k * B.size;
    if (isZero(slice, o, 32)) continue;
    out.set(slice.subarray(o, o + 32), o);
    const rb = reserveBytes(b58(slice.subarray(o, o + 32)));
    if (!rb) throw new Error("kamino scrub: reserve bytes missing");
    const reserveCum = getU(rb, RESERVE_CUM_RATE, 32);
    const obCum = getU(slice, o + 32, 32);
    const sf = getU(slice, o + 88, 16);
    if (reserveCum === 0n) {
      putU(out, o + 88, 16, scaled(sf, s));
      continue;
    }
    const nowSf = obCum === 0n ? sf : (sf * reserveCum) / obCum;
    const newCum = (reserveCum * 1000n) / 1001n;
    putU(out, o + 32, 32, newCum);
    putU(out, o + 88, 16, (scaled(nowSf, s) * newCum) / reserveCum);
  }
  out[KAMINO_SLICE.elevationGroup] = slice[KAMINO_SLICE.elevationGroup];
  return out;
}

// ---- marginfi account slice (bytes 72..1736: 16 balances of 104 B) ------------------------------------------------
export const MARGINFI_SLICE = { length: 1664, balance: 104, n: 16 } as const; // active u8 @0, bank @1, asset shares i128 @40, liability shares @56

export function scrubMarginfiAccount(slice: Uint8Array, s: Scale): Uint8Array {
  if (slice.length !== MARGINFI_SLICE.length) throw new Error("marginfi slice: wrong length");
  const out = new Uint8Array(MARGINFI_SLICE.length);
  for (let k = 0; k < MARGINFI_SLICE.n; k++) {
    const o = k * MARGINFI_SLICE.balance;
    if (slice[o] !== 1) continue;
    out[o] = 1;
    out.set(slice.subarray(o + 1, o + 33), o + 1);
    for (const f of [40, 56]) putU(out, o + f, 16, scaled(BigInt.asIntN(128, getU(slice, o + f, 16)), s));
  }
  return out;
}

// ---- Jupiter Lend position (bytes 8..71) and tick (bytes 8..27) slices ---------------------------------------------
export const JLEND_POSITION = { length: 63, vaultId: 0, nftId: 2, mint: 6, supply: 47, dust: 55 } as const;
export const JLEND_TICK = { length: 19, vaultId: 0, rawDebt: 11 } as const;

/** vaultId, nftId and position mint zeroed; supply and dust debt scaled; supply-only flag, tick and tick id kept. */
export function scrubJlendPosition(slice: Uint8Array, s: Scale): Uint8Array {
  if (slice.length !== JLEND_POSITION.length) throw new Error("jlend position slice: wrong length");
  const out = new Uint8Array(slice);
  out.fill(0, JLEND_POSITION.vaultId, JLEND_POSITION.mint + 32);
  putU(out, JLEND_POSITION.supply, 8, scaled(getU(slice, JLEND_POSITION.supply, 8), s));
  putU(out, JLEND_POSITION.dust, 8, scaled(getU(slice, JLEND_POSITION.dust, 8), s));
  return out;
}
/** vaultId and the tick's total raw debt (other borrowers' sum) zeroed; tick, liquidated flag and id count kept. */
export function scrubJlendTick(slice: Uint8Array): Uint8Array {
  if (slice.length !== JLEND_TICK.length) throw new Error("jlend tick slice: wrong length");
  const out = new Uint8Array(slice);
  out.fill(0, JLEND_TICK.vaultId, JLEND_TICK.vaultId + 2);
  out.fill(0, JLEND_TICK.rawDebt, JLEND_TICK.rawDebt + 8);
  return out;
}

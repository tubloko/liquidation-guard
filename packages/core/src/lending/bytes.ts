// Little-endian readers for lending account layouts (Kamino, marginfi, Jupiter Lend). Browser- and Node-safe:
// Uint8Array + DataView only. Fixed-point helpers return JS numbers: the map aggregates USD values, where a
// double's ~1e-16 relative precision is far below every other error source.
import { b58encode } from "../tx/base58.ts";

export const TWO_60 = 2 ** 60;
export const TWO_48 = 2 ** 48;

export class Le {
  private dv: DataView;
  constructor(readonly b: Uint8Array) {
    this.dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  }
  get length() {
    return this.b.length;
  }
  u8(o: number) {
    return this.dv.getUint8(o);
  }
  u16(o: number) {
    return this.dv.getUint16(o, true);
  }
  u32(o: number) {
    return this.dv.getUint32(o, true);
  }
  i32(o: number) {
    return this.dv.getInt32(o, true);
  }
  u64n(o: number) {
    return this.dv.getBigUint64(o, true);
  }
  i64n(o: number) {
    return this.dv.getBigInt64(o, true);
  }
  u64(o: number) {
    return Number(this.u64n(o));
  }
  i64(o: number) {
    return Number(this.i64n(o));
  }
  u128n(o: number) {
    return this.u64n(o) | (this.u64n(o + 8) << 64n);
  }
  i128n(o: number) {
    return BigInt.asIntN(128, this.u128n(o));
  }
  u256n(o: number) {
    return this.u128n(o) | (this.u128n(o + 16) << 128n);
  }
  /** Kamino "scaled fraction": u128 with 60 fractional bits. */
  sf(o: number) {
    return Number(this.u128n(o)) / TWO_60;
  }
  /** Kamino BigFractionBytes value: u256 with 60 fractional bits. */
  bsf(o: number) {
    return Number(this.u256n(o)) / TWO_60;
  }
  /** fixed::I80F48 (marginfi): i128 with 48 fractional bits. */
  i80f48(o: number) {
    return Number(this.i128n(o)) / TWO_48;
  }
  isZero(o: number, n: number) {
    for (let i = o; i < o + n; i++) if (this.b[i] !== 0) return false;
    return true;
  }
  pubkey(o: number) {
    return b58encode(this.b.subarray(o, o + 32));
  }
  /** null for the all-zero (default) key. */
  pubkeyOrNull(o: number) {
    return this.isZero(o, 32) ? null : this.pubkey(o);
  }
}

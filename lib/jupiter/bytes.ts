// Environment-neutral byte helpers (browser + Node): Uint8Array + DataView, no Buffer.
import { PublicKey } from "@solana/web3.js";

export function b64ToBytes(b64: string): Uint8Array {
  if (typeof atob === "function") {
    const s = atob(b64);
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(b64, "base64"));
}

export class Reader {
  private dv: DataView;
  constructor(public readonly bytes: Uint8Array) {
    this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  u8(o: number) { return this.dv.getUint8(o); }
  u32(o: number) { return this.dv.getUint32(o, true); }
  u64(o: number) { return this.dv.getBigUint64(o, true); }
  i64(o: number) { return this.dv.getBigInt64(o, true); }
  u128(o: number) { return this.u64(o) | (this.u64(o + 8) << 64n); }
  pubkey(o: number) { return new PublicKey(this.bytes.subarray(o, o + 32)).toBase58(); }
  startsWith(prefix: Uint8Array) {
    if (this.bytes.length < prefix.length) return false;
    for (let i = 0; i < prefix.length; i++) if (this.bytes[i] !== prefix[i]) return false;
    return true;
  }
}

export const hex = (h: string) => new Uint8Array(h.match(/../g)!.map((x) => parseInt(x, 16)));

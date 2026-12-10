// The msgpack subset Hyperliquid hashes L1 actions with (docs/hyperliquid-actions.md "Signing"). Matches Python
// `msgpack.packb` (the official SDK's encoder) for the values our actions contain: maps in insertion order (field order
// is part of the hash), strings (str8 and up, as packb does by default), booleans, null, arrays and integers in their
// smallest form. Floats are refused: the API wants prices and sizes as decimal strings, and a float would hash
// differently from the SDK's integer encoding.

export type Packable = string | number | boolean | null | Packable[] | { [k: string]: Packable };

class Out {
  private buf: number[] = [];
  u8(...b: number[]) {
    this.buf.push(...b);
  }
  be(v: bigint, bytes: number) {
    for (let i = bytes - 1; i >= 0; i--) this.buf.push(Number((v >> BigInt(8 * i)) & 0xffn));
  }
  bytes(b: Uint8Array) {
    for (const x of b) this.buf.push(x);
  }
  done(): Uint8Array {
    return Uint8Array.from(this.buf);
  }
}

const utf8 = new TextEncoder();

function int(o: Out, n: number) {
  if (!Number.isSafeInteger(n)) throw new Error(`msgpack: ${n} is not a safe integer`);
  const v = BigInt(n);
  if (n >= 0) {
    if (n < 0x80) o.u8(n);
    else if (n < 0x100) o.u8(0xcc, n);
    else if (n < 0x10000) (o.u8(0xcd), o.be(v, 2));
    else if (n < 0x100000000) (o.u8(0xce), o.be(v, 4));
    else (o.u8(0xcf), o.be(v, 8));
    return;
  }
  const t = (bits: number) => (v + (1n << BigInt(bits))) & ((1n << BigInt(bits)) - 1n);
  if (n >= -32) o.u8(0xe0 | (n + 32));
  else if (n >= -0x80) (o.u8(0xd0), o.be(t(8), 1));
  else if (n >= -0x8000) (o.u8(0xd1), o.be(t(16), 2));
  else if (n >= -0x80000000) (o.u8(0xd2), o.be(t(32), 4));
  else (o.u8(0xd3), o.be(t(64), 8));
}

function len(o: Out, n: number, fix: number, fixMax: number, w8: number | null, w16: number, w32: number) {
  if (n < fixMax) o.u8(fix | n);
  else if (w8 !== null && n < 0x100) o.u8(w8, n);
  else if (n < 0x10000) (o.u8(w16), o.be(BigInt(n), 2));
  else (o.u8(w32), o.be(BigInt(n), 4));
}

function enc(o: Out, x: Packable) {
  if (x === null) return o.u8(0xc0);
  if (x === true) return o.u8(0xc3);
  if (x === false) return o.u8(0xc2);
  if (typeof x === "number") return int(o, x);
  if (typeof x === "string") {
    const b = utf8.encode(x);
    len(o, b.length, 0xa0, 32, 0xd9, 0xda, 0xdb);
    return o.bytes(b);
  }
  if (Array.isArray(x)) {
    len(o, x.length, 0x90, 16, null, 0xdc, 0xdd);
    for (const y of x) enc(o, y);
    return;
  }
  if (typeof x === "object") {
    const keys = Object.keys(x);
    len(o, keys.length, 0x80, 16, null, 0xde, 0xdf);
    for (const k of keys) {
      if (x[k] === undefined) throw new Error(`msgpack: ${k} is undefined`);
      enc(o, k);
      enc(o, x[k]);
    }
    return;
  }
  throw new Error(`msgpack: cannot encode ${typeof x}`);
}

export function pack(x: Packable): Uint8Array {
  const o = new Out();
  enc(o, x);
  return o.done();
}

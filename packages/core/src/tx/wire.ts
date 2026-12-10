// Parser for the Solana transaction wire format (legacy and v0), dependency-free. Used by the guard (browser) and by
// the /api/rpc structural check (Edge), so both inspect the exact bytes that are signed / simulated / sent.
import { b58encode } from "./base58.ts";

export interface WireInstruction {
  programId: string;
  programIdIndex: number;
  accounts: { pubkey: string; index: number; isSigner: boolean; isWritable: boolean }[];
  data: Uint8Array;
}
export interface WireMessage {
  version: "legacy" | 0;
  numRequiredSignatures: number;
  numReadonlySigned: number;
  numReadonlyUnsigned: number;
  staticKeys: string[];
  recentBlockhash: string;
  instructions: WireInstruction[];
  lookupTableCount: number;
  bytes: Uint8Array;
}
export interface WireTransaction {
  signatures: Uint8Array[];
  message: WireMessage;
}

class Cursor {
  o = 0;
  constructor(readonly b: Uint8Array) {}
  u8(): number {
    if (this.o >= this.b.length) throw new Error("truncated transaction");
    return this.b[this.o++];
  }
  take(n: number): Uint8Array {
    if (this.o + n > this.b.length) throw new Error("truncated transaction");
    const s = this.b.subarray(this.o, this.o + n);
    this.o += n;
    return s;
  }
  shortvec(): number {
    let len = 0;
    for (let size = 0; size < 3; size++) {
      const elem = this.u8();
      len |= (elem & 0x7f) << (size * 7);
      if ((elem & 0x80) === 0) return len;
    }
    throw new Error("bad shortvec");
  }
}

/** Addresses loaded from lookup tables (only needed to inspect third-party txs, e.g. test fixtures; we never build them). */
export interface Loaded { writable: string[]; readonly: string[] }

export function parseMessage(bytes: Uint8Array, loaded?: Loaded): WireMessage {
  const c = new Cursor(bytes);
  let version: "legacy" | 0 = "legacy";
  const first = bytes[0];
  if (first & 0x80) {
    const v = first & 0x7f;
    if (v !== 0) throw new Error(`unsupported message version ${v}`);
    version = 0;
    c.u8();
  }
  const numRequiredSignatures = c.u8();
  const numReadonlySigned = c.u8();
  const numReadonlyUnsigned = c.u8();
  const nKeys = c.shortvec();
  const staticKeys: string[] = [];
  for (let i = 0; i < nKeys; i++) staticKeys.push(b58encode(c.take(32)));
  const recentBlockhash = b58encode(c.take(32));
  const nIx = c.shortvec();
  const raw: { programIdIndex: number; idx: number[]; data: Uint8Array }[] = [];
  for (let i = 0; i < nIx; i++) {
    const programIdIndex = c.u8();
    const n = c.shortvec();
    const idx: number[] = [];
    for (let k = 0; k < n; k++) idx.push(c.u8());
    const dl = c.shortvec();
    raw.push({ programIdIndex, idx, data: c.take(dl) });
  }
  let lookupTableCount = 0;
  if (version === 0) {
    lookupTableCount = c.shortvec();
    for (let i = 0; i < lookupTableCount; i++) {
      c.take(32);
      c.take(c.shortvec());
      c.take(c.shortvec());
    }
  }
  if (c.o !== bytes.length) throw new Error("trailing bytes after message");
  if (numRequiredSignatures > nKeys || numReadonlySigned > numRequiredSignatures || numReadonlyUnsigned > nKeys - numRequiredSignatures)
    throw new Error("inconsistent message header");
  const isSigner = (i: number) => i < numRequiredSignatures;
  const isWritable = (i: number) =>
    i < numRequiredSignatures
      ? i < numRequiredSignatures - numReadonlySigned
      : i < nKeys
        ? i < nKeys - numReadonlyUnsigned
        : i - nKeys < nW;
  const nW = loaded?.writable.length ?? 0;
  const key = (i: number) => {
    if (i < nKeys) return staticKeys[i];
    // Index into lookup-table addresses: resolvable only with `loaded`; the structural check rejects such txs anyway.
    const j = i - nKeys;
    const k = j < nW ? loaded?.writable[j] : loaded?.readonly[j - nW];
    return k ?? `lookup#${j}`;
  };
  const instructions = raw.map((r) => ({
    programId: key(r.programIdIndex),
    programIdIndex: r.programIdIndex,
    accounts: r.idx.map((i) => ({ pubkey: key(i), index: i, isSigner: isSigner(i), isWritable: isWritable(i) })),
    data: r.data,
  }));
  return { version, numRequiredSignatures, numReadonlySigned, numReadonlyUnsigned, staticKeys, recentBlockhash, instructions, lookupTableCount, bytes };
}

export function parseTransaction(bytes: Uint8Array, loaded?: Loaded): WireTransaction {
  const c = new Cursor(bytes);
  const n = c.shortvec();
  const signatures: Uint8Array[] = [];
  for (let i = 0; i < n; i++) signatures.push(c.take(64));
  const message = parseMessage(bytes.subarray(c.o), loaded);
  if (message.numRequiredSignatures !== n) throw new Error("signature count does not match the message header");
  return { signatures, message };
}

export function bytesToB64(b: Uint8Array): string {
  if (typeof btoa === "function") {
    let s = "";
    for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
    return btoa(s);
  }
  return Buffer.from(b).toString("base64");
}

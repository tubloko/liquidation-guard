// Reading a `getTransaction` answer (encoding "json", maxSupportedTransactionVersion 1): every instruction in
// execution order (top level, then its inner instructions) with its program id, account addresses and data bytes,
// plus the log lines and Anchor event payloads. Pure; browser and Node.
import { b58decode } from "@kroklabs/core/tx/base58";
import { b64ToBytes } from "@kroklabs/core/jupiter/bytes";

export interface TxJson {
  blockTime?: number | null;
  slot?: number;
  meta: {
    err: unknown;
    logMessages?: string[] | null;
    innerInstructions?: { index: number; instructions: RawIx[] }[] | null;
    loadedAddresses?: { writable?: string[]; readonly?: string[] } | null;
    preTokenBalances?: TokenBal[] | null;
    postTokenBalances?: TokenBal[] | null;
  } | null;
  transaction: { signatures: string[]; message: { accountKeys: string[]; instructions: RawIx[] } };
}
interface RawIx { programIdIndex: number; accounts: number[]; data: string; stackHeight?: number | null }
export interface TokenBal { accountIndex: number; mint: string; owner?: string; uiTokenAmount: { amount: string; decimals: number } }

export interface Ix {
  program: string;
  accounts: string[];
  data: Uint8Array;
  /** Index of the top-level instruction this one belongs to. */
  top: number;
  inner: boolean;
}

export function accountKeys(tx: TxJson): string[] {
  const la = tx.meta?.loadedAddresses ?? {};
  return [...tx.transaction.message.accountKeys, ...(la.writable ?? []), ...(la.readonly ?? [])];
}

/** Every instruction, each top-level one followed by its inner instructions. Undecodable data → empty bytes. */
export function instructions(tx: TxJson): Ix[] {
  const keys = accountKeys(tx);
  const inner = new Map<number, RawIx[]>();
  for (const g of tx.meta?.innerInstructions ?? []) inner.set(g.index, g.instructions);
  const conv = (ix: RawIx, top: number, isInner: boolean): Ix => {
    let data: Uint8Array;
    try {
      data = b58decode(ix.data);
    } catch {
      data = new Uint8Array();
    }
    return { program: keys[ix.programIdIndex], accounts: ix.accounts.map((i) => keys[i]), data, top, inner: isInner };
  };
  const out: Ix[] = [];
  tx.transaction.message.instructions.forEach((ix, i) => {
    out.push(conv(ix, i, false));
    for (const x of inner.get(i) ?? []) out.push(conv(x, i, true));
  });
  return out;
}

export const startsWith = (b: Uint8Array, p: Uint8Array) => b.length >= p.length && p.every((x, i) => b[i] === x);

/** Anchor's event-CPI tag: sha256("anchor:event")[..8], reversed as the program emits it. */
export const EVENT_IX_TAG = new Uint8Array([0xe4, 0x45, 0xa5, 0x2e, 0x51, 0xcb, 0x9a, 0x1d]);

/** "Program data: <base64>" payloads (Anchor `emit!`) emitted directly by `program`, in order. */
export function programData(tx: TxJson, program: string): Uint8Array[] {
  const out: Uint8Array[] = [];
  const stack: string[] = [];
  for (const l of tx.meta?.logMessages ?? []) {
    let m = /^Program (\S+) invoke \[\d+\]$/.exec(l);
    if (m) {
      stack.push(m[1]);
      continue;
    }
    m = /^Program (\S+) (success|failed)/.exec(l);
    if (m) {
      stack.pop();
      continue;
    }
    if (l.startsWith("Program data: ") && stack[stack.length - 1] === program) {
      try {
        out.push(b64ToBytes(l.slice(14).trim()));
      } catch {}
    }
  }
  return out;
}

/** Log lines written by `program` itself ("Program log: …" while it is the innermost running program). */
export function programLogs(tx: TxJson, program: string): string[] {
  const out: string[] = [];
  const stack: string[] = [];
  for (const l of tx.meta?.logMessages ?? []) {
    let m = /^Program (\S+) invoke \[\d+\]$/.exec(l);
    if (m) {
      stack.push(m[1]);
      continue;
    }
    m = /^Program (\S+) (success|failed)/.exec(l);
    if (m) {
      stack.pop();
      continue;
    }
    if (l.startsWith("Program log: ") && stack[stack.length - 1] === program) out.push(l.slice(13));
  }
  return out;
}

/** Little-endian reader with f64 (marginfi events) on top of the integer reads. */
export class Bytes {
  private dv: DataView;
  constructor(readonly b: Uint8Array) {
    this.dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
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
  u64(o: number) {
    return this.dv.getBigUint64(o, true);
  }
  i64(o: number) {
    return this.dv.getBigInt64(o, true);
  }
  f64(o: number) {
    return this.dv.getFloat64(o, true);
  }
}

/** Instruction discriminator: sha256("global:<name>")[..8], precomputed (no hashing at run time). */
export const hexBytes = (h: string) => new Uint8Array(h.match(/../g)!.map((x) => parseInt(x, 16)));

// Jupiter Perps reads for MANY wallets in as few getMultipleAccounts calls as possible.
// Each call carries the 6 custody accounts plus whole wallets' 12 position PDAs, at most 100 accounts per call
// (the RPC limit): 6 + 7 x 12 = 90. Every chunk is self-contained (custodies at the chunk's own slot), so each
// wallet is decoded with the same buildJupiterWallet as the single-wallet read, and wallets appear chunk by chunk.
import { CUSTODIES, CUSTODY_SYMBOLS } from "@kroklabs/core/jupiter/constants";
import { buildJupiterWallet, type JupiterWallet } from "@kroklabs/core/jupiter/positions";
import { walletPositionPdas, type PositionKey } from "@kroklabs/core/jupiter/pdas";

export const GMA_MAX_ACCOUNTS = 100;
export const PDAS_PER_WALLET = 12;

/** Owners per call so that custodies + owners x 12 <= max. */
export function walletsPerCall(max = GMA_MAX_ACCOUNTS): number {
  return Math.max(1, Math.floor((max - CUSTODY_SYMBOLS.length) / PDAS_PER_WALLET));
}

/** Splits owners (deduplicated, order kept) into calls of whole wallets. */
export function planJupiterBatches(owners: string[], max = GMA_MAX_ACCOUNTS): string[][] {
  const uniq = [...new Set(owners)];
  const n = walletsPerCall(max);
  const out: string[][] = [];
  for (let i = 0; i < uniq.length; i += n) out.push(uniq.slice(i, i + n));
  return out;
}

// PDA derivation (12 x findProgramAddress) is the slow part of a refresh; addresses never change, so cache them.
const pdaCache = new Map<string, PositionKey[]>();
export function cachedPdas(owner: string): PositionKey[] {
  let v = pdaCache.get(owner);
  if (!v) {
    v = walletPositionPdas(owner);
    pdaCache.set(owner, v);
  }
  return v;
}

/** Account keys of one call: the 6 custodies first, then each owner's 12 PDAs in order. */
export function batchKeys(owners: string[]): string[] {
  return [...CUSTODY_SYMBOLS.map((s) => CUSTODIES[s]), ...owners.flatMap((o) => cachedPdas(o).map((p) => p.pubkey))];
}

export type BatchResult = { owner: string; ok: true; wallet: JupiterWallet } | { owner: string; ok: false; error: string };

/** Decodes one call's answer into per-wallet results (a malformed wallet fails alone, not the whole call). */
export function splitBatch(owners: string[], slot: number, data: (Uint8Array | null)[], nowSec: number): BatchResult[] {
  const nc = CUSTODY_SYMBOLS.length;
  if (data.length !== nc + owners.length * PDAS_PER_WALLET) throw new Error("unexpected account count");
  const custodies = data.slice(0, nc);
  return owners.map((owner, i) => {
    const mine = data.slice(nc + i * PDAS_PER_WALLET, nc + (i + 1) * PDAS_PER_WALLET);
    try {
      return { owner, ok: true as const, wallet: buildJupiterWallet(owner, slot, [...mine, ...custodies], nowSec) };
    } catch (e) {
      return { owner, ok: false as const, error: e instanceof Error ? e.message : String(e) };
    }
  });
}

export type Gma = (keys: string[], signal?: AbortSignal) => Promise<{ slot: number; data: (Uint8Array | null)[] }>;

/**
 * Reads all owners, one getMultipleAccounts per planned chunk, sequentially; `onChunk` fires as each chunk lands
 * (progressive loading). A failed call reports every wallet of that chunk as failed with the call's error.
 */
export async function readJupiterBatched(
  owners: string[],
  gma: Gma,
  onChunk: (results: BatchResult[]) => void,
  o: { signal?: AbortSignal; nowSec?: () => number; max?: number } = {},
): Promise<BatchResult[]> {
  const all: BatchResult[] = [];
  for (const chunk of planJupiterBatches(owners, o.max)) {
    if (o.signal?.aborted) break;
    let res: BatchResult[];
    try {
      const keys = batchKeys(chunk);
      if (keys.length > (o.max ?? GMA_MAX_ACCOUNTS)) throw new Error("batch too large");
      const { slot, data } = await gma(keys, o.signal);
      res = splitBatch(chunk, slot, data, o.nowSec?.() ?? Math.floor(Date.now() / 1000));
    } catch (e) {
      if (o.signal?.aborted) break;
      const error = e instanceof Error ? e.message : String(e);
      res = chunk.map((owner) => ({ owner, ok: false as const, error }));
    }
    all.push(...res);
    onChunk(res);
  }
  return all;
}

// JSON-RPC client. In the browser it talks to /api/rpc (same origin); in scripts it takes an explicit URL.
// Pacing + backoff for scripts; never prints the URL.
import { b64ToBytes } from "../jupiter/bytes";

export class RpcError extends Error {
  constructor(message: string, public readonly status?: number) {
    super(message);
  }
}

export interface RpcOptions { url?: string; minGapMs?: number; retries?: number; signal?: AbortSignal }

let last = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function defaultRpcUrl(): string {
  if (typeof window !== "undefined") return "/api/rpc";
  return process.env.SOLANA_RPC_URL?.trim() || "https://api.mainnet-beta.solana.com";
}

export async function rpc<T = any>(method: string, params: unknown[], o: RpcOptions = {}): Promise<T> {
  const url = o.url ?? defaultRpcUrl();
  const retries = o.retries ?? 3;
  let lastErr: RpcError = new RpcError(`${method}: no attempt`);
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (o.minGapMs) {
      const wait = last + o.minGapMs - Date.now();
      if (wait > 0) await sleep(wait);
      last = Date.now();
    }
    let res: Response;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: o.signal,
      });
    } catch (e) {
      if (o.signal?.aborted) throw e;
      lastErr = new RpcError(`${method}: network error`);
      await sleep(800 * 2 ** attempt);
      continue;
    }
    if (res.status === 429 || res.status === 403 || res.status >= 500) {
      lastErr = new RpcError(`${method}: HTTP ${res.status}`, res.status);
      await sleep(800 * 2 ** attempt);
      continue;
    }
    const j: any = await res.json();
    if (j.error) throw new RpcError(`${method}: ${j.error.message ?? "error"}`, res.status);
    return j.result as T;
  }
  throw lastErr;
}

/** getMultipleAccounts (chunks of 100). Returns bytes or null per key, plus the context slot. */
export async function getMultipleAccounts(keys: string[], o: RpcOptions = {}): Promise<{ slot: number; data: (Uint8Array | null)[] }> {
  const out: (Uint8Array | null)[] = [];
  let slot = 0;
  for (let i = 0; i < keys.length; i += 100) {
    const r: any = await rpc("getMultipleAccounts", [keys.slice(i, i + 100), { encoding: "base64", commitment: "confirmed" }], o);
    slot = r.context.slot;
    for (const v of r.value) out.push(v ? b64ToBytes(v.data[0]) : null);
  }
  return { slot, data: out };
}

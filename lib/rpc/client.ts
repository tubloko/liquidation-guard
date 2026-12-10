// JSON-RPC client. In the browser it talks to the user's own RPC when one is saved in this browser
// (lib/settings/rpc.ts, localStorage only) and falls back to /api/rpc (same origin) when that endpoint fails; in
// scripts it takes an explicit URL. Pacing + backoff for scripts. Never prints or logs any URL.
import { b64ToBytes } from "@kroklabs/core/jupiter/bytes";
import { loadCustomRpc } from "../settings/rpc";

export class RpcError extends Error {
  /** `code` is set when the node answered with a JSON-RPC error (the request reached it and was refused). */
  constructor(message: string, public readonly status?: number, public readonly code?: number) {
    super(message);
  }
}

export interface RpcOptions { url?: string; minGapMs?: number; retries?: number; signal?: AbortSignal }

let last = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const PROXY_URL = "/api/rpc";

export function defaultRpcUrl(): string {
  if (typeof window !== "undefined") return PROXY_URL;
  return process.env.SOLANA_RPC_URL?.trim() || "https://api.mainnet-beta.solana.com";
}

/** Route of the last browser read: "custom" (own RPC answered), "fallback" (own RPC failed, /api/rpc used), "shared". */
export type RpcRoute = "custom" | "fallback" | "shared";
let route: RpcRoute = "shared";
const setRoute = (r: RpcRoute) => {
  if (r === route) return;
  route = r;
  try {
    window.dispatchEvent(new CustomEvent("lg:rpc-route", { detail: r }));
  } catch {}
};
export const rpcRoute = () => route;

async function rpcAt<T>(url: string, method: string, params: unknown[], o: RpcOptions): Promise<T> {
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
      if (attempt < retries) await sleep(800 * 2 ** attempt);
      continue;
    }
    if (res.status === 429 || res.status === 403 || res.status >= 500) {
      lastErr = new RpcError(`${method}: HTTP ${res.status}`, res.status);
      if (attempt < retries) await sleep(800 * 2 ** attempt);
      continue;
    }
    let j: any;
    try {
      j = await res.json();
    } catch {
      throw new RpcError(`${method}: HTTP ${res.status}, not JSON`, res.status);
    }
    if (j.error) throw new RpcError(`${method}: ${j.error.message ?? "error"}`, res.status, typeof j.error.code === "number" ? j.error.code : -1);
    return j.result as T;
  }
  throw lastErr;
}

/**
 * One JSON-RPC call. Explicit `o.url` wins. In the browser without `o.url`: the user's own RPC first (one retry),
 * then /api/rpc on any failure (aborts excepted). The custom URL never leaves this function except as the fetch target.
 */
export async function rpc<T = any>(method: string, params: unknown[], o: RpcOptions = {}): Promise<T> {
  if (o.url) return rpcAt<T>(o.url, method, params, o);
  const custom = typeof window !== "undefined" ? loadCustomRpc() : null;
  if (custom) {
    try {
      const r = await rpcAt<T>(custom, method, params, { ...o, retries: Math.min(o.retries ?? 1, 1) });
      setRoute("custom");
      return r;
    } catch (e) {
      if (o.signal?.aborted) throw e;
      setRoute("fallback");
    }
  } else setRoute("shared");
  return rpcAt<T>(defaultRpcUrl(), method, params, o);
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

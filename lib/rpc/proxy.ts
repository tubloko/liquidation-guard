// Allow-listed JSON-RPC forwarding, used by app/api/rpc/route.ts. Pure (fetch is injected) so it is unit-tested.
// Rules: read methods only; single requests only (no batches); upstream chain = SOLANA_RPC_URL (optional,
// server-side) then the public endpoint; on 429/403/5xx/network error try the next one. Upstream URLs are
// never logged or returned.

export const PUBLIC_RPC = "https://api.mainnet-beta.solana.com";

/** Read-only methods the browser may call. Nothing that sends or signs. */
export const ALLOWED_METHODS = new Set([
  "getMultipleAccounts",
  "getAccountInfo",
  "getBalance",
  "getTokenAccountBalance",
  "getLatestBlockhash",
  "getSignatureStatuses",
  "getSlot",
  "simulateTransaction",
]);

export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_KEYS = 100;

export interface ProxyResult { status: number; body: string; headers: Record<string, string> }

const json = (status: number, obj: unknown, extra: Record<string, string> = {}): ProxyResult => ({
  status,
  body: JSON.stringify(obj),
  headers: { "content-type": "application/json", "cache-control": "no-store", ...extra },
});
const rpcError = (status: number, id: unknown, code: number, message: string) =>
  json(status, { jsonrpc: "2.0", id: id ?? null, error: { code, message } });

export function upstreamChain(envUrl: string | undefined): string[] {
  const out: string[] = [];
  const u = envUrl?.trim();
  if (u && /^https:\/\//.test(u)) out.push(u);
  if (!out.includes(PUBLIC_RPC)) out.push(PUBLIC_RPC);
  return out;
}

/** Validates a request body. Returns the parsed request or an error result. */
export function validate(raw: string): { ok: true; req: { id: unknown; method: string; params: unknown } } | { ok: false; res: ProxyResult } {
  if (raw.length > MAX_BODY_BYTES) return { ok: false, res: rpcError(413, null, -32600, "request too large") };
  let req: any;
  try {
    req = JSON.parse(raw);
  } catch {
    return { ok: false, res: rpcError(400, null, -32700, "parse error") };
  }
  if (Array.isArray(req)) return { ok: false, res: rpcError(403, null, -32600, "batch requests are not allowed") };
  if (!req || typeof req !== "object" || typeof req.method !== "string")
    return { ok: false, res: rpcError(400, null, -32600, "invalid request") };
  if (!ALLOWED_METHODS.has(req.method)) return { ok: false, res: rpcError(403, req.id, -32601, `method not allowed: ${String(req.method).slice(0, 40)}`) };
  if (req.method === "getMultipleAccounts" && (!Array.isArray(req.params?.[0]) || req.params[0].length > MAX_KEYS))
    return { ok: false, res: rpcError(400, req.id, -32602, `getMultipleAccounts takes 1..${MAX_KEYS} keys`) };
  return { ok: true, req: { id: req.id ?? 1, method: req.method, params: req.params ?? [] } };
}

const RETRYABLE = (s: number) => s === 429 || s === 403 || s >= 500;

export async function forward(
  raw: string,
  envUrl: string | undefined,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 8000,
): Promise<ProxyResult> {
  const v = validate(raw);
  if (!v.ok) return v.res;
  const body = JSON.stringify({ jsonrpc: "2.0", ...v.req });
  const chain = upstreamChain(envUrl);
  let lastStatus = 502;
  for (let i = 0; i < chain.length; i++) {
    try {
      const r = await fetchImpl(chain[i], {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (RETRYABLE(r.status)) {
        lastStatus = r.status;
        continue;
      }
      const text = await r.text();
      return { status: r.status, body: text, headers: { "content-type": "application/json", "cache-control": "no-store", "x-upstream": i === 0 && chain.length > 1 ? "primary" : "public" } };
    } catch {
      lastStatus = 502;
    }
  }
  return rpcError(lastStatus === 429 ? 429 : 502, v.req.id, -32000, "all upstream RPC endpoints failed");
}

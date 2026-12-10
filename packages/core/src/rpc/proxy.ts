// Allow-listed JSON-RPC forwarding, used by the app's /api/rpc route (Edge). Pure (fetch is injected) so it is unit-tested.
// Rules: read methods, plus simulateTransaction / sendTransaction ONLY for a transaction that passes one of the four
// structural allow-lists: the Jupiter add-collateral request (src/tx/structural.ts), or, when it carries the Perps
// decrease-request discriminator, the Jupiter reduce request (src/tx/reduceStructural.ts), or, when it calls the klend
// program, the Kamino repay / add-collateral transaction (src/kamino/structural.ts), or, when it calls the marginfi
// program, the marginfi repay / add-collateral transaction (src/marginfi/structural.ts); no other transaction is relayed;
// single requests only (no batches); upstream chain = SOLANA_RPC_URL (optional,
// server-side) then the public endpoint; on 401-405/429/5xx, a non-JSON-RPC body, a key error or a network error try the next one. Upstream URLs are
// never logged or returned.
import { checkStructure } from "../tx/structural.ts";
import { checkReduceStructure, isReduceMessage } from "../tx/reduceStructural.ts";
import { checkKaminoStructure, isKaminoMessage } from "../kamino/structural.ts";
import { checkMarginfiStructure, isMarginfiMessage } from "../marginfi/structural.ts";
import { parseTransaction } from "../tx/wire.ts";
import { HAS_LENDING_SCAN, checkLendingScan } from "./lendingScans.ts";
import { HISTORY_METHODS, checkHistoryCall } from "./historyCalls.ts";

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
  "getBlockHeight", // expiry check of a signed request (finalized height vs lastValidBlockHeight)
  "getProgramAccounts", //     per-wallet lending discovery only: the exact filter shapes in ./lendingScans.ts
  "getTokenAccountsByOwner", // per-wallet lending discovery only: SPL Token, a 72-byte slice (./lendingScans.ts)
  "simulateTransaction", // add-collateral or reduce (Jupiter) / repay or deposit (Kamino, marginfi) tx only, sigVerify false (see checkTxParams)
  "sendTransaction", //     the same transactions only, signed (see checkTxParams)
  "getSignaturesForAddress", // per-wallet liquidation history only: one address, <= 1000 signatures (./historyCalls.ts)
  "getTransaction", //          the same: one signature, JSON encoding (./historyCalls.ts)
]);

export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_KEYS = 100;
export const MAX_TX_BYTES = 1232;
/**
 * Largest upstream answer forwarded. The biggest legitimate read is a getMultipleAccounts of 100 Kamino reserves
 * (~1.2 MB in base64); a discovery scan of an address that owns thousands of accounts (e.g. an AMM authority's token
 * accounts) is far larger and is refused instead of buffered. Not retried on the next upstream: it would be as large.
 */
export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

class TooLarge extends Error {}

/** The body as text, or TooLarge as soon as it passes `max` bytes (content-length first, then while streaming). */
async function readBodyCapped(r: Response, max: number): Promise<string> {
  const len = Number(r.headers.get("content-length") ?? "NaN");
  if (Number.isFinite(len) && len > max) {
    try {
      await r.body?.cancel();
    } catch {}
    throw new TooLarge();
  }
  if (!r.body) return await r.text();
  const reader = r.body.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) {
      try {
        await reader.cancel();
      } catch {}
      throw new TooLarge();
    }
    chunks.push(value);
  }
  const all = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) (all.set(c, o), (o += c.byteLength));
  return new TextDecoder().decode(all);
}

const COMMITMENTS = new Set(["processed", "confirmed", "finalized"]);
const SIM_KEYS = new Set(["encoding", "sigVerify", "replaceRecentBlockhash", "commitment", "accounts"]);
const SEND_KEYS = new Set(["encoding", "skipPreflight", "preflightCommitment", "maxRetries", "minContextSlot"]);

function b64decode(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const ADDR = (x: unknown) => typeof x === "string" && x.length >= 32 && x.length <= 44;
const READ_CFG_KEYS = new Set(["encoding", "commitment", "minContextSlot", "dataSlice"]);

/** Account reads: base64 only (no jsonParsed), known config keys, address-shaped keys. Returns an error or null. */
export function checkReadParams(method: string, params: unknown): string | null {
  if (method !== "getMultipleAccounts" && method !== "getAccountInfo") return null;
  if (!Array.isArray(params) || params.length < 1 || params.length > 2) return "expected [keys, config]";
  const keys = method === "getMultipleAccounts" ? params[0] : [params[0]];
  if (!Array.isArray(keys) || keys.length < 1 || !keys.every(ADDR)) return "bad account keys";
  const cfg = params[1] as Record<string, unknown> | undefined;
  if (cfg === undefined) return "config with encoding base64 is required";
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg) || cfg.encoding !== "base64") return "config.encoding must be base64";
  for (const k of Object.keys(cfg)) if (!READ_CFG_KEYS.has(k)) return `config key not allowed: ${k.slice(0, 30)}`;
  if (cfg.commitment !== undefined && !COMMITMENTS.has(cfg.commitment as string)) return "bad commitment";
  if (cfg.minContextSlot !== undefined && !Number.isInteger(cfg.minContextSlot)) return "bad minContextSlot";
  return null;
}

/** Validates simulateTransaction / sendTransaction params. Returns an error message or null. */
export function checkTxParams(method: string, params: unknown): string | null {
  if (!Array.isArray(params) || params.length !== 2 || typeof params[0] !== "string") return "expected [base64 transaction, config]";
  const cfg = params[1] as Record<string, unknown>;
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg) || cfg.encoding !== "base64") return "config.encoding must be base64";
  const allowed = method === "simulateTransaction" ? SIM_KEYS : SEND_KEYS;
  for (const k of Object.keys(cfg)) if (!allowed.has(k)) return `config key not allowed: ${k.slice(0, 30)}`;
  if (method === "simulateTransaction") {
    if (cfg.sigVerify !== false) return "sigVerify must be false";
    if (cfg.replaceRecentBlockhash !== undefined && typeof cfg.replaceRecentBlockhash !== "boolean") return "bad replaceRecentBlockhash";
    if (cfg.commitment !== undefined && !COMMITMENTS.has(cfg.commitment as string)) return "bad commitment";
    if (cfg.accounts !== undefined) {
      const a = cfg.accounts as { encoding?: unknown; addresses?: unknown };
      if (a.encoding !== "base64" || !Array.isArray(a.addresses) || a.addresses.length > 5 || !a.addresses.every((x) => typeof x === "string" && x.length <= 44))
        return "bad accounts config";
    }
  } else {
    if (cfg.skipPreflight !== undefined && cfg.skipPreflight !== false) return "skipPreflight is not allowed";
    if (cfg.preflightCommitment !== undefined && !COMMITMENTS.has(cfg.preflightCommitment as string)) return "bad preflightCommitment";
    if (cfg.maxRetries !== undefined && !(Number.isInteger(cfg.maxRetries) && (cfg.maxRetries as number) >= 0 && (cfg.maxRetries as number) <= 10)) return "bad maxRetries";
    if (cfg.minContextSlot !== undefined && !Number.isInteger(cfg.minContextSlot)) return "bad minContextSlot";
  }
  let bytes: Uint8Array;
  try {
    bytes = b64decode(params[0]);
  } catch {
    return "transaction is not base64";
  }
  if (bytes.length > MAX_TX_BYTES) return "transaction too large";
  try {
    const tx = parseTransaction(bytes);
    if (isKaminoMessage(tx.message)) checkKaminoStructure(tx.message);
    else if (isMarginfiMessage(tx.message)) checkMarginfiStructure(tx.message);
    else if (isReduceMessage(tx.message)) checkReduceStructure(tx.message);
    else checkStructure(tx.message);
    if (method === "sendTransaction" && tx.signatures.some((sig) => sig.every((b) => b === 0))) return "transaction is not signed";
  } catch (e) {
    return (e as Error).message.slice(0, 200);
  }
  return null;
}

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
  const readErr = checkReadParams(req.method, req.params);
  if (readErr) return { ok: false, res: rpcError(400, req.id, -32602, `${req.method}: ${readErr}`) };
  if (HAS_LENDING_SCAN.has(req.method)) {
    const err = checkLendingScan(req.method, req.params);
    if (err) return { ok: false, res: rpcError(403, req.id, -32602, `${req.method} refused: ${err}`) };
  }
  if (HISTORY_METHODS.has(req.method)) {
    const err = checkHistoryCall(req.method, req.params);
    if (err) return { ok: false, res: rpcError(403, req.id, -32602, `${req.method} refused: ${err}`) };
  }
  if (req.method === "simulateTransaction" || req.method === "sendTransaction") {
    const err = checkTxParams(req.method, req.params);
    if (err) return { ok: false, res: rpcError(403, req.id, -32602, `${req.method} refused: ${err}`) };
  }
  return { ok: true, req: { id: req.id ?? 1, method: req.method, params: req.params ?? [] } };
}

const RETRYABLE = (s: number) => s === 429 || s === 401 || s === 402 || s === 403 || s === 404 || s === 405 || s >= 500;
// Provider auth errors sent as HTTP 200 (OrbitFlare: -32401 missing key, -32402 invalid key, -32404 IP/region not allowed).
const AUTH_CODES = new Set([-32401, -32402, -32404]);

/** True when a 2xx body is not a JSON-RPC answer from a working endpoint: not JSON, no `jsonrpc`, or a key/auth error.
 *  A misconfigured SOLANA_RPC_URL (e.g. a web page URL or a wrong key) then falls through to the next upstream. */
export function unusableBody(text: string): boolean {
  let j: any;
  try {
    j = JSON.parse(text);
  } catch {
    return true;
  }
  if (!j || typeof j !== "object" || j.jsonrpc !== "2.0") return true;
  return !!j.error && AUTH_CODES.has(j.error.code);
}

/** Removes the upstream URL, its host and any query-string secret from a body, in case a provider echoes them. */
export function redactUpstream(text: string, upstream: string): string {
  if (upstream === PUBLIC_RPC) return text;
  const needles = new Set<string>([upstream]);
  try {
    const u = new URL(upstream);
    needles.add(u.host);
    u.searchParams.forEach((v) => v.length >= 8 && needles.add(v));
    for (const seg of u.pathname.split("/")) if (seg.length >= 16) needles.add(seg);
  } catch {}
  let out = text;
  for (const n of [...needles].sort((a, b) => b.length - a.length)) if (n) out = out.split(n).join("[upstream]");
  return out;
}

export async function forward(
  raw: string,
  envUrl: string | undefined,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 8000,
  maxResponseBytes = MAX_RESPONSE_BYTES,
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
      let rawText: string;
      try {
        rawText = await readBodyCapped(r, maxResponseBytes);
      } catch (e) {
        if (e instanceof TooLarge) return rpcError(413, v.req.id, -32000, "response too large");
        throw e;
      }
      if (i < chain.length - 1 && unusableBody(rawText)) {
        lastStatus = 502;
        continue;
      }
      const text = redactUpstream(rawText, chain[i]);
      // No header says which upstream answered (it would reveal whether a private endpoint is configured).
      return { status: r.status, body: text, headers: { "content-type": "application/json", "cache-control": "no-store" } };
    } catch {
      lastStatus = 502;
    }
  }
  return rpcError(lastStatus === 429 ? 429 : 502, v.req.id, -32000, "all upstream RPC endpoints failed");
}

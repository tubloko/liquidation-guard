// The only getSignaturesForAddress / getTransaction requests /api/rpc forwards: the per-wallet liquidation history
// (the app's per-wallet liquidation history). Exact shapes: one address and a bounded page of signatures; one signature, JSON encoding
// (no jsonParsed, no full block), transaction version up to 1. Each costs a history token on top of the general one
// (the app's edge gate), so a page cannot be used to crawl chain history in bulk. Pure; unit-tested.
export const HISTORY_METHODS = new Set(["getSignaturesForAddress", "getTransaction"]);
export const MAX_SIGNATURES = 1000;

const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SIG = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;
const COMMITMENTS = new Set(["confirmed", "finalized"]);

/** null when allowed, else why not. */
export function checkHistoryCall(method: string, params: unknown): string | null {
  if (!Array.isArray(params) || params.length !== 2) return "expected [value, config]";
  const cfg = params[1] as Record<string, unknown> | null;
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) return "config is required";
  if (cfg.commitment !== undefined && !COMMITMENTS.has(cfg.commitment as string)) return "bad commitment";
  if (method === "getSignaturesForAddress") {
    if (typeof params[0] !== "string" || !ADDR.test(params[0])) return "bad address";
    for (const k of Object.keys(cfg)) if (!["limit", "before", "commitment"].includes(k)) return `config key not allowed: ${k.slice(0, 30)}`;
    const l = cfg.limit;
    if (!Number.isInteger(l) || (l as number) < 1 || (l as number) > MAX_SIGNATURES) return `limit must be 1..${MAX_SIGNATURES}`;
    if (cfg.before !== undefined && (typeof cfg.before !== "string" || !SIG.test(cfg.before))) return "bad before";
    return null;
  }
  if (method === "getTransaction") {
    if (typeof params[0] !== "string" || !SIG.test(params[0])) return "bad signature";
    for (const k of Object.keys(cfg)) if (!["encoding", "maxSupportedTransactionVersion", "commitment"].includes(k)) return `config key not allowed: ${k.slice(0, 30)}`;
    if (cfg.encoding !== "json") return "config.encoding must be json";
    if (cfg.maxSupportedTransactionVersion !== 0 && cfg.maxSupportedTransactionVersion !== 1) return "maxSupportedTransactionVersion must be 0 or 1";
    return null;
  }
  return "method not allowed";
}

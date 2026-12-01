// "Bring your own RPC": a user-supplied Solana RPC URL kept ONLY in this browser (localStorage) and meant to be used
// client-side instead of the shared /api/rpc proxy. This module owns storage, validation and the connection test.
// The data layer (lib/rpc/client.ts) reads it through `loadCustomRpc()` and falls back to /api/rpc when it fails.
export const RPC_KEY = "lg:rpc:v1";

export type RpcUrlCheck = { ok: true; url: string } | { ok: false; error: string };

/** https only; no credentials in the userinfo part; must parse as a URL. */
export function validateRpcUrl(input: string): RpcUrlCheck {
  const raw = input.trim();
  if (!raw) return { ok: false, error: "Paste an RPC URL first." };
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, error: "That is not a URL. It should look like https://your-provider.example/your-key." };
  }
  if (u.protocol !== "https:") return { ok: false, error: "Use an https:// URL: the key in it must not travel unencrypted." };
  if (u.username || u.password) return { ok: false, error: "Remove the user:password@ part; put the key in the path or query as your provider shows it." };
  return { ok: true, url: u.toString() };
}

/** Host only, for display: never show the path or query (they usually hold the key). */
export function rpcHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "custom endpoint";
  }
}

export function loadCustomRpc(): string | null {
  try {
    const v = localStorage.getItem(RPC_KEY);
    const c = v ? validateRpcUrl(v) : null;
    return c && c.ok ? c.url : null;
  } catch {
    return null;
  }
}

export function saveCustomRpc(url: string | null): void {
  try {
    if (url) localStorage.setItem(RPC_KEY, url);
    else localStorage.removeItem(RPC_KEY);
    window.dispatchEvent(new Event("lg:rpc"));
  } catch {}
}

export type RpcTest = { ok: true; ms: number; slot: number; warning?: string } | { ok: false; error: string };

/** Accounts per batched read the cockpit sends (6 custodies + 7 wallets x 12 position PDAs). */
export const BATCH_TEST_ACCOUNTS = 90;
const SOL_CUSTODY = "7xS2gz2bTp3fwCC7knJvUWTEU9Tycczu6VhJYKgi1wdz";

/**
 * getSlot from the browser straight to the endpoint (answers, allows CORS, latency), then one getMultipleAccounts
 * of the size the cockpit uses: some free plans cap it (e.g. 10 accounts), which works but falls back on every read.
 */
export async function testRpc(url: string, signal?: AbortSignal, fetchImpl: typeof fetch = fetch): Promise<RpcTest> {
  const t0 = Date.now();
  try {
    const r = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getSlot", params: [{ commitment: "confirmed" }] }),
      signal,
    });
    if (!r.ok) return { ok: false, error: r.status === 401 || r.status === 403 ? `The endpoint refused the request (HTTP ${r.status}). Check the key.` : `The endpoint answered HTTP ${r.status}.` };
    const j = (await r.json()) as { result?: unknown; error?: { message?: string } };
    if (typeof j.result !== "number") return { ok: false, error: j.error?.message ? `RPC error: ${j.error.message}` : "The endpoint did not answer like a Solana RPC." };
    const ms = Date.now() - t0;
    let warning: string | undefined;
    try {
      const b = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "getMultipleAccounts", params: [Array(BATCH_TEST_ACCOUNTS).fill(SOL_CUSTODY), { encoding: "base64", dataSlice: { offset: 0, length: 0 } }] }),
        signal,
      });
      const bj = (await b.json().catch(() => ({}))) as { error?: { message?: string } };
      if (!b.ok || bj.error)
        warning = `It refused a batched read of ${BATCH_TEST_ACCOUNTS} accounts${bj.error?.message ? ` (“${bj.error.message.slice(0, 80)}”)` : ` (HTTP ${b.status})`}: position reads will fall back to the shared endpoint.`;
    } catch {
      warning = `A batched read of ${BATCH_TEST_ACCOUNTS} accounts did not answer: position reads may fall back to the shared endpoint.`;
    }
    return { ok: true, ms, slot: j.result, warning };
  } catch {
    return { ok: false, error: "No answer. The URL may be wrong, offline, or it does not allow requests from a browser (CORS)." };
  }
}

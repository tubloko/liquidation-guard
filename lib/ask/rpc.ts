// Ask Krok's Solana RPC: read-only by construction (plan §3 "Hard lines in code"). The only request it can build is
// one of READ_METHODS; there is no send, simulate or signing path, and test/ask.test.ts asserts it. The spike's tool
// needs getMultipleAccounts only. Server RPC: SOLANA_RPC_URL (never logged) or the public endpoint.
import { b64ToBytes } from "@kroklabs/core/jupiter/bytes";

export const READ_METHODS = ["getMultipleAccounts"] as const;
export type ReadMethod = (typeof READ_METHODS)[number];

export interface AskRpc {
  /** Account bytes per key (null = no account), up to 100 keys per call. */
  gma(keys: string[]): Promise<(Uint8Array | null)[]>;
}

export function askRpc(o: { url?: string; timeoutMs?: number; fetchImpl?: typeof fetch } = {}): AskRpc & { calls: number } {
  const url = o.url ?? (process.env.SOLANA_RPC_URL?.trim() || "https://api.mainnet-beta.solana.com");
  const f = o.fetchImpl ?? fetch;
  const call = async (method: ReadMethod, params: unknown[]) => {
    if (!(READ_METHODS as readonly string[]).includes(method)) throw new Error("method not allowed");
    const r = await f(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(o.timeoutMs ?? 8000),
    });
    if (!r.ok) throw new Error(`chain read failed (HTTP ${r.status})`);
    const j = (await r.json()) as { result?: unknown; error?: { message?: string } };
    if (j.error) throw new Error("chain read refused");
    return j.result;
  };
  const self = {
    calls: 0,
    async gma(keys: string[]) {
      const out: (Uint8Array | null)[] = [];
      for (let i = 0; i < keys.length; i += 100) {
        self.calls++;
        const r = (await call("getMultipleAccounts", [keys.slice(i, i + 100), { encoding: "base64", commitment: "confirmed" }])) as { value: ({ data: [string, string] } | null)[] };
        for (const v of r.value) out.push(v ? b64ToBytes(v.data[0]) : null);
      }
      return out;
    },
  };
  return self;
}

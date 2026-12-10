// Ask Krok's Solana RPC: read-only by construction (plan §3 "Hard lines in code"). The only requests it can build are
// READ_METHODS (account reads and the two discovery scans the site's readers use); there is no send, simulate or
// signing path, and test/ask.test.ts asserts it. Server RPC: SOLANA_RPC_URL (never logged) or the public endpoint.
// Adapters give the open core's readers (lending, GMTrade, marginfi) exactly this client.
import { b64ToBytes } from "@kroklabs/core/jupiter/bytes";
import * as K from "@kroklabs/core/lending/kamino";
import { SOL_MINT } from "@kroklabs/core/lending/groups";
import { MAIN_SOL_RESERVE } from "@kroklabs/core/kamino/read";
import { TOKEN_PROGRAM, TOKEN_SLICE, type LendingIo } from "@kroklabs/core/lending/wallet";
import type { GmtradeIo } from "@kroklabs/core/gmtrade/wallet";

export const READ_METHODS = ["getMultipleAccounts", "getProgramAccounts", "getTokenAccountsByOwner"] as const;
export type ReadMethod = (typeof READ_METHODS)[number];

type Filter = Parameters<LendingIo["gpa"]>[1][number];

export interface AskRpc {
  /** Account bytes per key (null = no account), any number of keys (split by 100). */
  gma(keys: string[]): Promise<(Uint8Array | null)[]>;
  /** As gma, with each account's owner program (marginfi's reader needs it). */
  gmo?(keys: string[]): Promise<({ data: Uint8Array; owner: string } | null)[]>;
  gpa?(program: string, filters: Filter[], slice: { offset: number; length: number }): Promise<{ pubkey: string; data: Uint8Array }[]>;
  tokenAccounts?(owner: string): Promise<Uint8Array[]>;
}

export function askRpc(o: { url?: string; timeoutMs?: number; fetchImpl?: typeof fetch; retries?: number } = {}): Required<AskRpc> & { calls: number } {
  const url = o.url ?? (process.env.SOLANA_RPC_URL?.trim() || "https://api.mainnet-beta.solana.com");
  const f = o.fetchImpl ?? fetch;
  const call = async (method: ReadMethod, params: unknown[]): Promise<unknown> => {
    if (!(READ_METHODS as readonly string[]).includes(method)) throw new Error("method not allowed");
    for (let i = 0; ; i++) {
      self.calls++;
      const r = await f(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(o.timeoutMs ?? 8000),
      });
      if ((r.status === 429 || r.status >= 500) && i < (o.retries ?? 1)) {
        await new Promise((res) => setTimeout(res, 700 * 2 ** i));
        continue;
      }
      if (!r.ok) throw Object.assign(new Error(`chain read failed (HTTP ${r.status})`), { status: r.status });
      const j = (await r.json()) as { result?: unknown; error?: { message?: string } };
      if (j.error) throw new Error("chain read refused");
      return j.result;
    }
  };
  type Acc = { data: [string, string]; owner: string } | null;
  const gmaRaw = async (keys: string[]): Promise<Acc[]> => {
    const out: Acc[] = [];
    for (let i = 0; i < keys.length; i += 100) {
      const r = (await call("getMultipleAccounts", [keys.slice(i, i + 100), { encoding: "base64", commitment: "confirmed" }])) as { value: Acc[] };
      out.push(...r.value);
    }
    return out;
  };
  const self = {
    calls: 0,
    gma: async (keys: string[]) => (await gmaRaw(keys)).map((v) => (v ? b64ToBytes(v.data[0]) : null)),
    gmo: async (keys: string[]) => (await gmaRaw(keys)).map((v) => (v ? { data: b64ToBytes(v.data[0]), owner: v.owner } : null)),
    gpa: async (program: string, filters: Filter[], slice: { offset: number; length: number }) => {
      const r = (await call("getProgramAccounts", [program, { encoding: "base64", commitment: "confirmed", filters, dataSlice: slice }])) as { pubkey: string; account: { data: [string, string] } }[];
      return r.map((a) => ({ pubkey: a.pubkey, data: b64ToBytes(a.account.data[0]) }));
    },
    tokenAccounts: async (owner: string) => {
      const r = (await call("getTokenAccountsByOwner", [owner, { programId: TOKEN_PROGRAM }, { encoding: "base64", commitment: "confirmed", dataSlice: TOKEN_SLICE }])) as { value: { account: { data: [string, string] } }[] };
      return r.value.map((a) => b64ToBytes(a.account.data[0]));
    },
  };
  return self;
}

/** The lending readers' io (packages/core/src/lending/wallet.ts) over the Ask client. */
export const lendingIo = (rpc: Required<AskRpc>): LendingIo => ({ gpa: rpc.gpa, tokenAccounts: rpc.tokenAccounts, gma: rpc.gma });

/** GMTrade's io over the Ask client; prices from GMTrade's keeper price API (token mints only, never a wallet). */
export function gmtradeIo(rpc: Required<AskRpc>, prices: GmtradeIo["prices"]): GmtradeIo {
  return { gpa: rpc.gpa, gma: rpc.gma, prices };
}

/** SOL's price from chain: Kamino main market's SOL reserve through its Scope feed (2 account reads), or null. */
export async function chainSolPrice(rpc: AskRpc): Promise<{ price: number; ts: number } | null> {
  const [b] = await rpc.gma([MAIN_SOL_RESERVE]);
  if (!b) return null;
  const r = K.parseReserve(MAIN_SOL_RESERVE, b);
  if (r.mint !== SOL_MINT) return null;
  const cfg = K.parseScopeConfig(b);
  const [feed] = cfg.feed ? await rpc.gma([cfg.feed]) : [null];
  const p = feed ? K.scopeChainPrice(feed, cfg.chain) : null;
  if (p && p.price > 0) return { price: p.price, ts: p.ts };
  return r.price > 0 ? { price: r.price, ts: r.priceTs } : null;
}

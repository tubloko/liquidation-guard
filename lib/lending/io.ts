// LendingIo over JSON-RPC (lib/rpc/client.ts): in the browser the user's own RPC first, then /api/rpc (whose
// allow-list forwards exactly these scan shapes, packages/core/src/rpc/lendingScans.ts); on the server (Telegram worker) the
// server's SOLANA_RPC_URL or the public endpoint. Counts calls by kind, for the card's "calls per refresh" line.
import { b64ToBytes } from "@kroklabs/core/jupiter/bytes";
import { getMultipleAccounts, rpc, type RpcOptions } from "../rpc/client";
import { TOKEN_PROGRAM, TOKEN_SLICE, type LendingIo } from "@kroklabs/core/lending/wallet";

export interface CallCount { gpa: number; tok: number; gma: number }
export const noCalls = (): CallCount => ({ gpa: 0, tok: 0, gma: 0 });

/** `timeoutMs`: a time limit for each call (its own AbortSignal), for the server worker; the browser passes none. */
export function rpcLendingIo(o: RpcOptions & { timeoutMs?: number } = {}, count: CallCount = noCalls()): LendingIo & { count: CallCount } {
  const { timeoutMs, ...base } = o;
  const per = (x: RpcOptions): RpcOptions => (timeoutMs ? { ...x, signal: x.signal ? AbortSignal.any([x.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs) } : x);
  // Scans are retried once at most: a rate limit is handled by the loader (it lists the wallet at the next refresh).
  const scanBase: RpcOptions = { ...base, retries: Math.min(base.retries ?? 1, 1) };
  return {
    count,
    async gpa(program, filters, slice) {
      count.gpa++;
      const r = await rpc<{ pubkey: string; account: { data: [string, string] } }[]>(
        "getProgramAccounts",
        [program, { encoding: "base64", commitment: "confirmed", filters, dataSlice: slice }],
        per(scanBase),
      );
      return r.map((a) => ({ pubkey: a.pubkey, data: b64ToBytes(a.account.data[0]) }));
    },
    async tokenAccounts(owner) {
      count.tok++;
      const r = await rpc<{ value: { account: { data: [string, string] } }[] }>(
        "getTokenAccountsByOwner",
        [owner, { programId: TOKEN_PROGRAM }, { encoding: "base64", commitment: "confirmed", dataSlice: TOKEN_SLICE }],
        per(scanBase),
      );
      return r.value.map((a) => b64ToBytes(a.account.data[0]));
    },
    async gma(keys) {
      count.gma += Math.ceil(keys.length / 100);
      const out: (Uint8Array | null)[] = [];
      for (let i = 0; i < keys.length; i += 100) out.push(...(await getMultipleAccounts(keys.slice(i, i + 100), per(base))).data);
      return out;
    },
  };
}

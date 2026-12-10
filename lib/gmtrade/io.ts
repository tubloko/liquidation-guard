// GmtradeIo over JSON-RPC (lib/rpc/client.ts) and the keeper price API: in the browser the user's own RPC first, then
// /api/rpc (whose allow-list forwards exactly the discovery shape of ./wallet.ts, packages/core/src/rpc/lendingScans.ts); on the
// server (Telegram worker) SOLANA_RPC_URL or the public endpoint. Counts calls for the card and the docs.
import { b64ToBytes } from "@kroklabs/core/jupiter/bytes";
import { getMultipleAccounts, rpc, type RpcOptions } from "../rpc/client";
import { noGmCalls, type GmCallCount } from "./loader";
import { fetchPrices } from "./fetchPrices";
import type { GmtradeIo } from "@kroklabs/core/gmtrade/wallet";

export function rpcGmtradeIo(o: RpcOptions & { timeoutMs?: number } = {}, count: GmCallCount = noGmCalls()): GmtradeIo & { count: GmCallCount } {
  const { timeoutMs, ...base } = o;
  const per = (x: RpcOptions): RpcOptions => (timeoutMs ? { ...x, signal: x.signal ? AbortSignal.any([x.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs) } : x);
  return {
    count,
    async gpa(program, filters, slice) {
      count.gpa++;
      const r = await rpc<{ pubkey: string; account: { data: [string, string] } }[]>(
        "getProgramAccounts",
        [program, { encoding: "base64", commitment: "confirmed", filters, dataSlice: slice }],
        per({ ...base, retries: Math.min(base.retries ?? 1, 1) }),
      );
      return r.map((a) => ({ pubkey: a.pubkey, data: b64ToBytes(a.account.data[0]) }));
    },
    async gma(keys) {
      count.gma += Math.ceil(keys.length / 100);
      return (await getMultipleAccounts(keys, per(base))).data;
    },
    async prices(mints) {
      count.prices++;
      return fetchPrices(mints, { signal: per(base).signal });
    },
  };
}

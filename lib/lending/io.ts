// LendingIo over JSON-RPC (lib/rpc/client.ts): in the browser the user's own RPC first, then /api/rpc (whose
// allow-list forwards exactly these scan shapes, lib/rpc/lendingScans.ts); on the server (Telegram worker) the
// server's SOLANA_RPC_URL or the public endpoint. Counts calls by kind, for the card's "calls per refresh" line.
import { b64ToBytes } from "../jupiter/bytes";
import { getMultipleAccounts, rpc, type RpcOptions } from "../rpc/client";
import { TOKEN_PROGRAM, TOKEN_SLICE, type LendingIo } from "./wallet";

export interface CallCount { gpa: number; tok: number; gma: number }
export const noCalls = (): CallCount => ({ gpa: 0, tok: 0, gma: 0 });

export function rpcLendingIo(o: RpcOptions = {}, count: CallCount = noCalls()): LendingIo & { count: CallCount } {
  // Scans are retried once at most: a rate limit is handled by the loader (it lists the wallet at the next refresh).
  const scanOpts: RpcOptions = { ...o, retries: Math.min(o.retries ?? 1, 1) };
  return {
    count,
    async gpa(program, filters, slice) {
      count.gpa++;
      const r = await rpc<{ pubkey: string; account: { data: [string, string] } }[]>(
        "getProgramAccounts",
        [program, { encoding: "base64", commitment: "confirmed", filters, dataSlice: slice }],
        scanOpts,
      );
      return r.map((a) => ({ pubkey: a.pubkey, data: b64ToBytes(a.account.data[0]) }));
    },
    async tokenAccounts(owner) {
      count.tok++;
      const r = await rpc<{ value: { account: { data: [string, string] } }[] }>(
        "getTokenAccountsByOwner",
        [owner, { programId: TOKEN_PROGRAM }, { encoding: "base64", commitment: "confirmed", dataSlice: TOKEN_SLICE }],
        scanOpts,
      );
      return r.value.map((a) => b64ToBytes(a.account.data[0]));
    },
    async gma(keys) {
      count.gma += Math.ceil(keys.length / 100);
      return (await getMultipleAccounts(keys, o)).data;
    },
  };
}

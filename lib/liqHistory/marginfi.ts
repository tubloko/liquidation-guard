// marginfi liquidations, from the program's own Anchor events ("Program data:" log lines). Layouts: marginfi IDL 0.1.12.
//   Receivership (start_liquidation → withdraw / repay → end_liquidation): `LiquidationReceiverEvent` at the end carries
//   the account and the USD values the program measured: assets seized and liability repaid. Penalty = seized − repaid
//   (the premium; capped by the FeeState max fee, docs/liq-cost.md). The account's own LendingAccountWithdraw /
//   LendingAccountRepay events in the same transaction name the tokens.
//   Classic (lending_account_liquidate): `LendingAccountLiquidateEvent` names the liquidatee and both banks' mints but
//   holds token balances only, no USD: the row shows the pair, size and penalty are not valued.
import { b58encode } from "@kroklabs/core/tx/base58";
import { MARGINFI_PROGRAM } from "@kroklabs/core/lending/marginfi";
import { tokenSymbol } from "@kroklabs/core/lending/tokens";
import { Bytes, hexBytes, programData, startsWith, type TxJson } from "./txjson";
import type { LiqEvent } from "./types";

const EV_RECEIVER = hexBytes("2883e0dc975318e6");
const EV_LIQUIDATE = hexBytes("a6a0f99ab72717f2");
const EV_WITHDRAW = hexBytes("03dc94f321f93658");
const EV_REPAY = hexBytes("10dc376f07501019");

const key = (d: Uint8Array, o: number) => b58encode(d.subarray(o, o + 32));
/** AccountEventHeader { signer: Option<Pubkey>, marginfi_account, authority, group } → account and the next offset. */
function header(d: Uint8Array, o: number): { account: string; authority: string; next: number } {
  const some = d[o] === 1;
  const p = o + 1 + (some ? 32 : 0);
  return { account: key(d, p), authority: key(d, p + 32), next: p + 96 };
}

export interface MarginfiLiqRaw {
  kind: "receivership" | "classic";
  account: string;
  seizedUsd: number | null;
  repaidUsd: number | null;
  assetMints: string[];
  liabilityMints: string[];
}

export function marginfiRaw(tx: TxJson): MarginfiLiqRaw[] {
  if (!tx.meta || tx.meta.err) return [];
  const out: MarginfiLiqRaw[] = [];
  const withdrawn = new Map<string, string[]>();
  const repaid = new Map<string, string[]>();
  const add = (m: Map<string, string[]>, k: string, v: string) => m.set(k, [...new Set([...(m.get(k) ?? []), v])]);
  for (const d of programData(tx, MARGINFI_PROGRAM)) {
    try {
      if (startsWith(d, EV_WITHDRAW) || startsWith(d, EV_REPAY)) {
        const h = header(d, 8);
        add(startsWith(d, EV_WITHDRAW) ? withdrawn : repaid, h.account, key(d, h.next + 32)); // bank, then mint
      } else if (startsWith(d, EV_RECEIVER) && d.length >= 92) {
        const r = new Bytes(d);
        const account = key(d, 8);
        out.push({ kind: "receivership", account, seizedUsd: r.f64(72), repaidUsd: r.f64(80), assetMints: withdrawn.get(account) ?? [], liabilityMints: repaid.get(account) ?? [] });
      } else if (startsWith(d, EV_LIQUIDATE)) {
        const h = header(d, 8);
        const o = h.next; // liquidatee account, its authority, asset bank, asset mint, liability bank, liability mint
        out.push({ kind: "classic", account: key(d, o), seizedUsd: null, repaidUsd: null, assetMints: [key(d, o + 96)], liabilityMints: [key(d, o + 160)] });
      }
    } catch {
      // a truncated payload: skip it
    }
  }
  return out;
}

const names = (mints: string[]) => (mints.length ? mints.map((m) => tokenSymbol(m)).join("+") : "?");

export function marginfiLiquidations(tx: TxJson, sig?: string): LiqEvent[] {
  return marginfiRaw(tx).map((r) => {
    const ok = r.seizedUsd !== null && r.repaidUsd !== null && Number.isFinite(r.seizedUsd) && Number.isFinite(r.repaidUsd);
    return {
      venue: "marginfi",
      time: tx.blockTime ?? 0,
      market: `${names(r.assetMints)}/${names(r.liabilityMints)}`,
      sizeUsd: ok ? r.repaidUsd : null,
      penaltyUsd: ok ? Math.max(0, r.seizedUsd! - r.repaidUsd!) : null,
      kind: "partial",
      source: "event",
      how: r.kind === "receivership" ? "Seized − repaid in the program's event" : "Classic liquidation: the event has token amounts only",
      account: r.account,
      tx: sig ?? tx.transaction.signatures[0],
    } satisfies LiqEvent;
  });
}

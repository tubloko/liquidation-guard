// Kamino (klend) liquidations, from the program's own log lines in the transaction. klend emits no event; it logs
//   RefreshObligation:  "Borrow: <SYM> amount: <raw> value: <USD> value_bf: <USD>", "Deposit: <SYM> amount: <raw> value: <USD>"
//   the liquidation:    "Obligation is liquidated with liquidation bonus: <N> bps, liquidation amount (rounded): <raw>"
// (the same lines the 2026-12-09 accuracy check read, docs/liq-cost.md). The liquidate instruction
// (liquidate_obligation_and_redeem_reserve_collateral, v1 or v2) names the obligation (account 1), the repay reserve's
// mint (5) and the withdraw reserve's mint (8). Repaid USD = raw amount x the repaid borrow's value / amount at the
// refresh just before; penalty = repaid x bonus (the borrower loses the whole bonus; the protocol takes part of it from
// the liquidator, K055).
import { KLEND_PROGRAM } from "@kroklabs/core/lending/kamino";
import { tokenSymbol } from "@kroklabs/core/lending/tokens";
import { hexBytes, instructions, programLogs, startsWith, type TxJson } from "./txjson";
import type { LiqEvent } from "./types";

const LIQ_V1 = hexBytes("b1479abce2854a37");
const LIQ_V2 = hexBytes("a2a1238f1ebbb967");

interface Leg { sym: string; amount: number; usd: number }
export interface KaminoLiqRaw {
  obligation: string;
  repayMint: string;
  withdrawMint: string;
  bonusBps: number;
  repaidRaw: number;
  borrows: Leg[];
  deposits: Leg[];
}

/** The liquidations of a transaction, in order, with the borrow / deposit lines of the refresh before each. */
export function kaminoRaw(tx: TxJson): KaminoLiqRaw[] {
  if (!tx.meta || tx.meta.err) return [];
  const ixs = instructions(tx).filter((ix) => ix.program === KLEND_PROGRAM && (startsWith(ix.data, LIQ_V1) || startsWith(ix.data, LIQ_V2)));
  if (!ixs.length) return [];
  const found: { bonusBps: number; repaidRaw: number; borrows: Leg[]; deposits: Leg[] }[] = [];
  let borrows: Leg[] = [];
  let deposits: Leg[] = [];
  for (const l of programLogs(tx, KLEND_PROGRAM)) {
    if (l === "Instruction: RefreshObligation") {
      borrows = [];
      deposits = [];
      continue;
    }
    let m = /^Borrow: (\S+) amount: ([\d.]+) value: ([\d.]+)/.exec(l);
    if (m) {
      borrows.push({ sym: m[1], amount: Number(m[2]), usd: Number(m[3]) });
      continue;
    }
    m = /^Deposit: (\S+) amount: ([\d.]+) value: ([\d.]+)/.exec(l);
    if (m) {
      deposits.push({ sym: m[1], amount: Number(m[2]), usd: Number(m[3]) });
      continue;
    }
    m = /liquidated with liquidation bonus: (\d+) bps, liquidation amount \(rounded\): ([\d.]+)/.exec(l);
    if (m) found.push({ bonusBps: Number(m[1]), repaidRaw: Number(m[2]), borrows, deposits });
  }
  // A liquidate instruction that failed inside a successful transaction cannot happen (the transaction would fail), so
  // instructions and log lines pair one to one; anything else is not decoded.
  if (found.length !== ixs.length) return [];
  return ixs.map((ix, i) => ({ obligation: ix.accounts[1], repayMint: ix.accounts[5], withdrawMint: ix.accounts[8], ...found[i] }));
}

/** The leg whose symbol is the mint's symbol; the only leg when there is one. */
function pick(legs: Leg[], mint: string): Leg | null {
  const want = tokenSymbol(mint).toLowerCase();
  return legs.find((l) => l.sym.toLowerCase() === want) ?? (legs.length === 1 ? legs[0] : null);
}

export function kaminoLiquidations(tx: TxJson, sig?: string): LiqEvent[] {
  return kaminoRaw(tx).map((r) => {
    const debt = pick(r.borrows, r.repayMint);
    const coll = pick(r.deposits, r.withdrawMint);
    const repaidUsd = debt && debt.amount > 0 ? (r.repaidRaw * debt.usd) / debt.amount : null;
    return {
      venue: "kamino",
      time: tx.blockTime ?? 0,
      market: `${coll?.sym ?? tokenSymbol(r.withdrawMint)}/${debt?.sym ?? tokenSymbol(r.repayMint)}`,
      sizeUsd: repaidUsd,
      penaltyUsd: repaidUsd === null ? null : (repaidUsd * r.bonusBps) / 1e4,
      kind: "partial",
      source: "log",
      how: `Repaid × bonus ${(r.bonusBps / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}% from the program's log`,
      account: r.obligation,
      tx: sig ?? tx.transaction.signatures[0],
    } satisfies LiqEvent;
  });
}

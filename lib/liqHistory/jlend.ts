// Jupiter Lend (vaults program) liquidations, from the program's Anchor events: `logLiquidate` { signer, colAmount,
// debtAmount, to } after each `liquidate` instruction (vaults IDL). Jupiter Lend liquidates a range of ticks, not one
// position: the event is vault-level and names no borrower, so it feeds the market feed only (no per-wallet history).
// The instruction names the vault config (account 4), the supply (collateral) mint (6) and the borrow (debt) mint (7).
// Debt repaid in USD needs the debt token's decimals and price; penalty = repaid x the vault's liquidation penalty
// (VaultConfig u16 @22; equal to reward / repaid in 1,609 / 1,609 recorded liquidations, docs/liq-cost.md).
import { JLEND_VAULTS_PROGRAM } from "@kroklabs/core/lending/jlend";
import { tokenSymbol } from "@kroklabs/core/lending/tokens";
import { Bytes, hexBytes, instructions, programData, startsWith, type TxJson } from "./txjson";
import type { LiqEvent } from "./types";

const IX_LIQUIDATE = hexBytes("dfb3e27d302e274a");
const EV_LIQUIDATE = hexBytes("9a80ca9341e9c349");

export interface JlendLiqRaw { vaultConfig: string; supplyMint: string; borrowMint: string; colRaw: bigint; debtRaw: bigint }

export function jlendRaw(tx: TxJson): JlendLiqRaw[] {
  if (!tx.meta || tx.meta.err) return [];
  const ixs = instructions(tx).filter((ix) => ix.program === JLEND_VAULTS_PROGRAM && startsWith(ix.data, IX_LIQUIDATE));
  if (!ixs.length) return [];
  const evs = programData(tx, JLEND_VAULTS_PROGRAM)
    .filter((d) => startsWith(d, EV_LIQUIDATE) && d.length >= 88)
    .map((d) => {
      const r = new Bytes(d);
      return { colRaw: r.u64(40), debtRaw: r.u64(48) };
    });
  if (evs.length !== ixs.length) return [];
  return ixs.map((ix, i) => ({ vaultConfig: ix.accounts[4], supplyMint: ix.accounts[6], borrowMint: ix.accounts[7], ...evs[i] }));
}

export interface JlendContext {
  /** Liquidation penalty of a vault (fraction), by its VaultConfig address. */
  penalty(vaultConfig: string): number | undefined;
  /** USD price of a mint; undefined = not valued. */
  usd(mint: string): number | undefined;
}

/** Decimals of a mint from the transaction's own token balances. */
export function txDecimals(tx: TxJson, mint: string): number | undefined {
  const b = [...(tx.meta?.preTokenBalances ?? []), ...(tx.meta?.postTokenBalances ?? [])].find((x) => x.mint === mint);
  return b?.uiTokenAmount?.decimals;
}

export function jlendLiquidations(tx: TxJson, ctx: JlendContext): LiqEvent[] {
  return jlendRaw(tx).map((r) => {
    const dec = txDecimals(tx, r.borrowMint);
    const px = ctx.usd(r.borrowMint);
    const pen = ctx.penalty(r.vaultConfig);
    const repaidUsd = dec !== undefined && px !== undefined ? (Number(r.debtRaw) / 10 ** dec) * px : null;
    return {
      venue: "jlend",
      time: tx.blockTime ?? 0,
      market: `${tokenSymbol(r.supplyMint)}/${tokenSymbol(r.borrowMint)}`,
      sizeUsd: repaidUsd,
      penaltyUsd: repaidUsd !== null && pen !== undefined ? repaidUsd * pen : null,
      kind: "partial",
      source: "event",
      how: pen !== undefined ? `Repaid × the vault's penalty ${(pen * 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%` : "Repaid from the program's event",
      tx: tx.transaction.signatures[0],
    } satisfies LiqEvent;
  });
}

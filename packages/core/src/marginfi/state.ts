// marginfi legs as weighted legs (../kamino/math.ts KState), valued exactly as the Borrow positions row
// (../lending/marginfi.ts marginfiExposure): each bank's own oracle price, assets at (price - conf) x maintenance asset
// weight (e-mode boost, isolated = 0), liabilities at (price + conf) x maintenance liability weight; the confidence is
// folded into each leg's weight. Shared by the action sheet's fresh read (./read.ts) and the row (../lending/wallet.ts).
import * as M from "../lending/marginfi.ts";
import { isPartlySol } from "../lending/groups.ts";
import { tokenSymbol } from "../lending/tokens.ts";
import type { KState, WeightedLeg } from "../kamino/math.ts";

export interface Shares { bank: string; assetShares: number; liabShares: number }

/** A balance that counts as debt / as collateral (shares above dust). Kept here, not in ./accounts.ts, so the row
 *  reader does not load the account decoders. */
export const isLiability = (b: Pick<Shares, "liabShares">) => b.liabShares > 0.0001;
export const isAsset = (b: Pick<Shares, "assetShares" | "liabShares">) => !isLiability(b) && b.assetShares > 0.0001;

/**
 * Legs of `balances` with the row's rule. Throws when a leg that counts has no price. E-mode is recomputed from the
 * liability banks of THESE balances, so a full repay that changes the account's e-mode is valued as the program would.
 */
export function stateOf(balances: Shares[], f: { mbanks: Map<string, M.MBank>; prices: Map<string, { price: number; conf: number } | null> }, solPrice: number | null): KState {
  const emode = M.emodeMaintWeights({ balances }, f.mbanks);
  const collateral: WeightedLeg[] = [], debt: WeightedLeg[] = [];
  for (const b of balances) {
    const B = f.mbanks.get(b.bank);
    if (!B) throw new Error("A bank of the account was not read");
    const liab = isLiability(b), asset = isAsset(b);
    if (!liab && !asset) continue;
    const pc = f.prices.get(b.bank);
    const aw = B.riskTier === 1 ? 0 : Math.max(B.assetWeightMaint, (B.emodeTag ? emode.get(B.emodeTag) : undefined) ?? 0);
    if (!pc || !(pc.price > 0)) {
      if (asset && aw === 0) continue; // adds nothing to the weighted collateral whatever its price
      throw new Error(`A bank's oracle (${B.setup}) has no price here`);
    }
    const leg = (amount: number, weight: number): WeightedLeg => ({
      reserve: b.bank, mint: B.mint, symbol: tokenSymbol(B.mint), decimals: B.decimals, price: pc.price, weight, amount,
      sol: M.isSolBank(B), partlySol: isPartlySol(B.mint) || undefined,
    });
    if (liab) debt.push(leg((b.liabShares * B.liabShareValue) / 10 ** B.decimals, (B.liabWeightMaint * (pc.price + pc.conf)) / pc.price));
    else collateral.push(leg((b.assetShares * B.assetShareValue) / 10 ** B.decimals, (aw * (pc.price - pc.conf)) / pc.price));
  }
  return { collateral, debt, solPrice };
}

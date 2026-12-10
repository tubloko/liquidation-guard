// Display labels of borrow positions, kept apart from the decoders (./wallet.ts) so the board can import them in its
// first load while the reader itself is loaded only when the cockpit starts reading (lib/hooks/useLending.ts).
import type { LendingProtocol } from "../data/lendingSchema";
import type { LendingLeg } from "@kroklabs/core/lending/wallet";

export const RULE: Record<LendingProtocol, string> = {
  kamino: "Liquidatable when borrow-factor-adjusted debt ≥ Σ deposits × liquidation threshold (in an elevation group: the group's threshold, borrow factor 1), at each reserve's Scope price (what refresh_reserve writes before a liquidation).",
  marginfi: "Liquidatable when Σ liabilities × (price + conf) × maintenance liability weight ≥ Σ assets × (price − conf) × maintenance asset weight (e-mode boosts applied; isolated assets count 0), at each bank's own oracle.",
  jlend: "Liquidatable when the position's tick ratio > debt per collateral × the vault's liquidation threshold; priced here with on-chain Kamino reserve prices, not Jupiter Lend's own oracle (±0.3%).",
};

/** One-line label of a position: "JitoSOL / USDC" (collateral symbols / debt symbols). */
export function positionPair(p: { collateral: LendingLeg[]; debt: LendingLeg[] }): string {
  const s = (ls: LendingLeg[]) => (ls.length ? ls.map((l) => l.symbol).join("+") : "—");
  return `${s(p.collateral)} / ${s(p.debt)}`;
}

export const PROTOCOL_NAME: Record<LendingProtocol, string> = { kamino: "Kamino", marginfi: "marginfi", jlend: "Jupiter Lend" };

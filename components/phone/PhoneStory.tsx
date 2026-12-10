"use client";
// SYNTHETIC DATA ONLY. The phone view fed with made-up positions (three perps, two borrow), for screenshots of the
// list and the tap-to-top behaviour without reading a wallet. Served only with DESIGN_PREVIEW=1 (app/design/phone).
import type { CockpitRow } from "@/lib/multi/merge";
import type { LendingRow } from "@/lib/lending/rows";
import type { WalletTag } from "@/lib/watchlist/types";
import { riskState } from "@kroklabs/core/risk-core/types";
import PhoneView from "./PhoneView";
import { jupiterLiqCost, kaminoLiqCost, phoenixLiqCost, restoreLiqCost } from "@kroklabs/core/risk-core/liqCost";

/** Not a real address: a fixed pattern of base58 characters. */
const OWNER = "StoryWa11etNotRea1111111111111111111111111111".slice(0, 44);
const WALLET: WalletTag = { address: OWNER, label: "Main", color: "#8fb0ff", access: "watch" };
const perp = (i: number, venue: "jupiter" | "phoenix", market: string, side: "long" | "short", mark: number, d: number): CockpitRow => ({
  id: `${OWNER}|story:${i}`, venueId: `story:${i}`, owner: OWNER, venue, market, side, sizeUsd: 40_000, collateralUsd: 4_000, entryPrice: mark, markPrice: mark, pnlUsd: 0,
  liquidationPrice: side === "long" ? mark * (1 - d) : mark * (1 + d), distance: d, state: riskState(d), burnPerHourUsd: 0.4, burnMethod: "measured", notes: [], account: "SOL", ahead: null, wallet: WALLET,
  liqCost: venue === "jupiter" ? jupiterLiqCost({ sizeUsd: 40_000, maxLossUsd: 40_000 * 0.0026, closeFeeUsd: 40_000 * 0.0006, borrowFeeUsd: 0 }) : phoenixLiqCost(),
});
const ROWS: CockpitRow[] = [perp(0, "jupiter", "SOL", "long", 142.5, 0.046), perp(1, "jupiter", "BTC", "short", 91_200, 0.21), perp(2, "phoenix", "ETH", "long", 3_050, 0.33)];
const LENDING: LendingRow[] = [
  {
    id: "kamino:story", protocol: "kamino", account: "story", market: "Main market",
    collateral: [{ mint: "m1", symbol: "JitoSOL", amount: 120, usd: 20_000, sol: true }], debt: [{ mint: "m2", symbol: "USDC", amount: 12_000, usd: 12_000, sol: false }],
    collateralUsd: 20_000, debtUsd: 12_000, health: 1.25, buffer: 0.2, ltv: 0.6, liqLtv: 0.75, trigger: "sol-down", solPrice: 142.5, liqPrice: 142.5 * 0.88, distance: 0.12,
    state: "safe", priceAgeS: 12, exposure: null, notes: [], rowId: `${OWNER}|kamino:story`, owner: OWNER, wallet: WALLET,
    liqCost: kaminoLiqCost({ collateral: [{ usd: 20_000, sol: true }], debt: [{ usd: 12_000, sol: false }], liqLtv: 0.75, debtUsd: 12_000, bfDebtUsd: 12_000, k: 0.88 }, { closeFactor: 0.1, insolvencyLtv: 0.95, minFullUsd: 2, maxAtOnceUsd: 2_500_000, collBonusBps: [100], debtBonusBps: [100], emodeMaxBonusBps: null }),
  },
  {
    id: "jlend:story", protocol: "jlend", account: "story2", market: "Vault 1",
    collateral: [{ mint: "m3", symbol: "JLP", amount: 5_000, usd: 22_000, sol: false }], debt: [{ mint: "m2", symbol: "USDC", amount: 15_000, usd: 15_000, sol: false }],
    collateralUsd: 22_000, debtUsd: 15_000, health: 1.4, buffer: 0.29, ltv: 0.68, liqLtv: 0.9, trigger: "jlp", solPrice: 142.5, liqPrice: null, distance: null,
    state: "safe", priceAgeS: 12, exposure: null, notes: [], rowId: `${OWNER}|jlend:story`, owner: OWNER, wallet: WALLET,
    liqCost: restoreLiqCost("jlend", { debtUsd: 15_000, wA: 0.9, wL: 1, rate: 0.01 }),
  },
];
const noop = () => {};

export default function PhoneStory({ alert }: { alert: boolean }) {
  return (
    <PhoneView
      wallet={WALLET}
      rows={ROWS}
      lending={LENDING}
      canAdd={(r) => r.id.endsWith(":0") || r.id.endsWith(":1")}
      canActLending={(r) => r.protocol === "kamino"}
      onAdd={noop}
      onLend={noop}
      alert={alert ? { id: `${OWNER}|kamino:story`, missing: null, venue: "Lending" } : null}
      loadingFirst={false}
      lendLoading={false}
      incomplete={null}
      onRetry={noop}
      onFullView={noop}
    />
  );
}

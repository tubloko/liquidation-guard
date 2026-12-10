# If liquidated: what a liquidation would cost (2026-12-09)

Each position shows one line, **If liquidated ≈ $X penalty · $Y repaid / closed**, inside places that already exist:
the action sheets (add collateral, repay or add), the Closest card and the phone view's top position. No new card.
Every number is an estimate at the position's liquidation price. Code: `packages/core/src/risk-core/liqCost.ts` (pure),
`components/ui/LiqCostLine.tsx`; parameters decoded in `lib/lending/{kamino,marginfi,jlend}.ts`, `packages/core/src/gmtrade/layout.ts`;
method text on `/method#liq-cost`. Tests: `test/liqCost.test.ts`, `test/lendingWallet.test.ts`; recorded liquidations
in `packages/core/test/fixtures/liq-cost/events.json` (numbers and token symbols only).

"Penalty" = what the position loses beyond the debt repaid (borrow) or beyond the fees a normal close at the same price
pays (perps). For perps the collateral is mostly gone at the liquidation price anyway; the penalty is the extra.

## Rules per venue and their sources

| Venue | Rule | Parameters (where read) | Source |
|---|---|---|---|
| Kamino | Partial. One liquidation repays min(close factor × total debt, largest borrow, max at once, largest collateral / (1 + bonus)); all of it when LTV at the threshold ≥ insolvency LTV or a borrow < min full value. Bonus at the threshold = max(min bonus of collateral reserve, of debt reserve), e-mode: ≤ group max bonus, ≤ 1 − no-bf LTV. Worst pair shown ("up to"). | LendingMarket @126 close factor %, @127 insolvency LTV %, @128 min full USD, @136 max at once USD; ReserveConfig @4874 min bonus bps, @4876 max, @4878 bad-debt, @4871 protocol share %; elevation group u16 @0 max bonus. Main market 2026-12-09: 10%, 95%, $2, $2.5M; SOL/USDC/USDT min 100 bps, ETH 500; groups 300–1000 bps. | klend v1.28.0 rules as ported in keeper-solana-live `kamino/sizing.py`, `live/prep.py` (bonus), `kamino/fullpath.py` (offsets); K055 card (protocol keeps 50% of the bonus; the borrower loses all of it). |
| marginfi | Partial: liquidation may only bring the account back to its threshold (receivership End fails with HealthyAccount otherwise; classic: health after ≤ 0). Per 1% the weighted collateral is past the threshold: repaid = 1% × weighted debt / (wL − (1 + p) wA); (1 + p) wA ≥ wL → all of it. p = max(max(FeeState liquidation max fee, 5%), classic liquidator + insurance fee f of the debt bank, as f / (1 − f) of the repaid debt). wA, wL = the account's average maintenance weights. | FeeState PDA `HoMNdUF3…` I80F48 @120 = 0.06 (2026-12-09; one more key in the batched read); Bank @1544 / @1548 u32 fees (0 = 2.5%; 165 of 166 banks default). | keeper-solana-live `marginfi/mfi.py`, `marginfi/mliq.py` (marginfi-v2 main @ 8665b8d1); K149 card. |
| Jupiter Lend | Partial, same restore rule with wA = vault liquidation threshold, wL = 1, p = vault liquidation penalty. | VaultConfig u16 @22 liquidation penalty (1e4 = 100%), vaults IDL. | keeper-solana-live `jlend/jl.py` (liquidate.rs port), `jlend/idl/vaults.json`. The partial-to-threshold behaviour follows the program port; Jupiter's docs page does not state it. |
| Jupiter Perps | Full close. Nothing is returned: penalty = max loss − close fee − borrow fee = size / max leverage (0.2% at 500×). | Position + custody (already read); API fallback: max loss from the API's liquidation price. | IDL `LiquidateFullPositionEvent` (liquidationFeeUsd, transferAmountUsd); 24 events below. Pool `liquidationRewardBps` = 150 is not the borrower's loss. |
| GMTrade | Full close, liquidation fee = size × market liquidation fee factor; collateral left returned. | Market config u128 @600 (×1e20), next to the liquidation fee receiver factor 0.99 @584; 0.0005 or 0.0003. | GMX v2 docs (liquidation fee); the offset was located on market bytes and matches 300 / 300 TradeEvents (clean-room rules of docs/gmtrade.md kept: no GMTrade/GMX source opened). |
| Phoenix | Not available. | — | docs.phoenix.trade margin-and-risk/liquidations: partial market liquidation, backstop, ADL; no fee or size rule published. |
| Hyperliquid | Market orders on the book first, no clearance fee, margin left returned; above $100k of position value 20% at a time (30 s cooldown); backstop (liquidator vault, or the HIP-3 dex's own backstop) only below 2/3 of maintenance margin, and then the maintenance margin is lost. Shown: "up to" the maintenance margin at the liquidation price. | Margin tiers per market (`metaAndAssetCtxs` marginTables; maintenance = value / (2 × tier max leverage) − deduction). | https://hyperliquid.gitbook.io/hyperliquid-docs/trading/liquidations, …/trading/margin-tiers (docs/hyperliquid.md). |

## Accuracy against recorded liquidations

| Venue | Events | Result |
|---|---|---|
| Kamino | 60 random main-market liquidations Sep–Nov 2026, from klend's own program logs (borrow / deposit values of refresh_obligation, "liquidation_close_factor_pct: 10", "liquidation bonus: N bps", amount) | Bonus = predicted in 56 / 60; the 4 others had several reserves and paid less than the worst pair (never more). Repaid = 10% of total debt in 53 / 60; 7 repaid less (liquidators chose less); none more than predicted. For the pair the liquidator chose, bonus rate = max(min bonus of the two reserves) in 980 / 980 research events (Sep–Nov, k055_classified). |
| marginfi | 87 receivership liquidations Sep–Nov (seized − repaid at spot) | Since the FeeState change on 2026-10-12: 36 events at 5.1–6.3% (34 ≤ 6.0%; the 2 at 6.33% are the spot / EMA valuation gap). Before: up to 9.9% (cap was 10%). Amount not checked (needs the account state before each event). |
| Jupiter Lend | 1,609 liquidations (research K053) | reward / repaid = the vault's penalty in 1,609 / 1,609 (1%, 3%, 5% vaults). Amount not checked. |
| Jupiter Perps | 24 latest liquidateFullPosition4 events (2026-12-09) | Returned to the trader: $0 in 24 / 24. Kept = 75–100% of size / 500 (median 97.3%): price moves past the liquidation price before execution, so the estimate is an upper bound. Collateral = kept + fees + loss exactly in 24 / 24. |
| GMTrade | 300 latest liquidation TradeEvents | Fee = size × factor in 300 / 300; position fully closed and collateral returned in 300 / 300. |

## Not verified

- marginfi and Jupiter Lend amounts (the restore-to-threshold size): rule from the program ports, not compared with
  events (needs each account's state just before its liquidation). marginfi average weights ignore per-leg weight
  differences when the account has several banks; accounts under the $5 closeout and bad-debt accounts are not modelled.
- Kamino: which reserve pair a liquidator chooses (worst pair shown); bad-debt bonus branch (no-bf LTV ≥ 99%) not
  modelled; markets other than the main market read with the same offsets (their own market account).
- Jupiter Perps API fallback rows: penalty from the API's liquidation price (not compared with chain).
- GMTrade: user fee discounts (if any) are not applied to the liquidation fee; the 90 events at 3 bps are the market's
  own factor, not a discount.
- Phoenix: no rule.
- Hyperliquid: the share of backstop takeovers was not measured; "up to" is the worst case. For a cross position the
  backstop takes every cross position and the whole cross margin left; the line shows this position's maintenance
  margin only.

Reproduce: scratch scripts used on 2026-12-09 are saved with the screenshots in
`krok-labs docs/liq-radar/research/2026-12-09-liq-cost/scripts/` (read-only RPC; the key is read from the local env file and
never printed).

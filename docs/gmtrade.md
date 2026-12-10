# GMTrade positions (clean-room implementation)

The cockpit reads every watched wallet's open **GMTrade** (GMX-Solana) perps positions from chain and shows them in the
**GMTrade** card, in **Closest to liquidation**, the summary, the what-if slider, the in-tab alerts and the Telegram
alerts. Code: `lib/gmtrade/*` (constants, layout, math, prices, wallet, loader, io), the allow-listed listing in
`packages/core/src/rpc/lendingScans.ts`, rows in `lib/gmtrade/rows.ts`.

**Status: unverified.** The numbers have been checked against real liquidations (below), not against GMTrade's own
liquidation price display (it needs a connected wallet). Until that parity exists every GMTrade row is marked
*Unverified* and is **never shown as Safe**: a position that would be Safe shows *Unverified* (risk level Unknown, so
the board's headline cannot read Safe); Watch, Danger and Liquidated are shown and alerted, labelled unverified.

## Clean-room rules

GMTrade's Rust SDK / program source (`gmsol-*` crates, `gmsol-labs/gmx-solana`) and GMX v2's contracts are BUSL-1.1.
None of it was opened, downloaded or searched. Sources used, and nothing else:

1. Public documentation: GMX v2 docs (https://docs.gmx.io/docs/trading/fees/, https://docs.gmx.io/docs/trading/liquidations/, https://docs.gmx.io/docs/trading/order-types/) and GMTrade docs (https://docs.gmtrade.xyz/about/trading).
2. The program's Anchor IDL, read from its on-chain IDL account (an interface description).
3. Raw account data and transactions from mainnet RPC.
4. GMTrade's public keeper API (prices, the `kind` of a position) and GMTrade's public indexer (TradeEvents of
   liquidations, each the decoded event of a transaction; three checked byte-for-byte against the transaction).
5. GMTrade's website, only to find those two public API origins (no wallet connected, no computation code read).

Where the docs are silent, the rule was derived from on-chain observations, and the observation is recorded below.

## Provenance log

| Item | Value / rule | Source |
|---|---|---|
| Program | `Gmso1uvJnLbawvw7yezdfCDcPydwW2s2iqG3w6MDucLo` | Bitquery's public GMTrade docs name it (https://docs.bitquery.io/docs/perpetuals/solana/gmtrade-perpetuals-api/); confirmed on chain (executable, upgradeable loader) and by its IDL account (`anchor:idl` seed): IDL `gmsol_store` 0.11.0, `address` = this program. |
| Store | `CTDLvGGXnoxvqLyTpGzdGLg9pD6JexKxKXSV8tqqo8bN` | On chain: the one Store account (discriminator from the IDL); `store` of all 59,024 Position and 103 Market accounts. |
| Position layout | 680 bytes; owner @56, market_token @88, collateral_token @120, kind @42, size_in_tokens @184, collateral_amount @200, size_in_usd @216, borrowing_factor @232, funding_fee_amount_per_size @248 | IDL type `Position` / `PositionState` (bytemuck, repr C; explicit padding fields), offsets computed from the IDL; every Position account on chain is 680 bytes. |
| Market layout | 9,176 bytes; name @24, meta @88 (market/index/long/short mints), config @248, pools @1960, clocks @4008, funding factor @4136 | IDL types `Market`, `MarketConfig`, `Pools`, `PoolStorage`, `Pool`, `Clocks`, `OtherState`; all 103 markets are 9,176 bytes. |
| Market address | PDA `["market", store, market_token_mint]` | IDL instruction `initialize_market` (account `market`, `pda.seeds`); matches 103 / 103 market accounts. |
| Owner = wallet | Position.owner is the user's wallet | On chain: the owner of a sampled position is a system account; GMTrade's keeper API `user(owner)` returns that position. |
| Side | kind 1 = long, 2 = short | Keeper API `user.positions.kind` = "short" for a kind-2 account; open positions split 3,459 / 3,647. TradeEvent `flags` bit 0 = long (the PnL formula matches with it on 400 / 400 liquidations). |
| Empty accounts | A position account with size 0 is kept after a close (52k of 59k) | On chain; the listing slices `size_in_usd` and skips zeros. |
| Units | USD and factors x 1e20; prices = USD x 1e20 per raw token unit | IDL constant `MARKET_USD_UNIT` = 1e20; keeper API prices (e.g. USDC 0.99989 = 99988700000000 x 1e6 / 1e20) equal the TradeEvent prices of the same tokens. |
| Prices | keeper API `tokens(store)`: every Store token (76, ~14 KB) each refresh, so the request does not reveal a wallet's markets; a needed mint missing from it is asked for by mint (100 per request); min, max, ts, isOpen; decimals and name from `meta` | GMTrade web app bundle names `keeper-prod-api.gmtrade.xyz/graphql`; schema by GraphQL introspection. On-chain `PriceFeed` accounts are written only at keeper execution: 17 of 4,695 younger than 10 min on 2026-12-08, so they are not used. |
| Mark | (min + max) / 2 | https://docs.gmx.io/docs/trading/order-types/ ("Mark price"). |
| PnL | long: size_in_tokens x index.min − size_in_usd; short: size_in_usd − size_in_tokens x index.max | https://docs.gmx.io/docs/trading/liquidations/ ("minPrice … for long positions and the maximum index price (maxPrice) for short positions"); equals the program's `pnl` in 400 / 400 liquidation TradeEvents (exact). |
| Collateral value | collateral_amount x collateral.min | https://docs.gmx.io/docs/trading/liquidations/ ("Collateral value always uses the minimum collateral token price"). |
| Borrow fee | size_in_usd x (cumulative factor of the side − position's factor) / 1e20, in USD; `borrowing_factor` pool: long_token_amount = longs, short_token_amount = shorts | https://docs.gmx.io/docs/trading/fees/ ("Borrow fees", formula). Side mapping and units from TradeEvents: before/after borrowing factor x size = `total_borrowing_fee_amount` x collateral price on 501 / 517 closes and 329 / 330 liquidations (the rest: capped by insolvency); 1,000 / 1,000 events consistent with the side mapping. |
| Borrow rate | kink: base x usage (+ above-optimal slope beyond optimal), power model when optimal = 0; usage = max(reserved / (pool x reserve_factor), reserved / (pool x open_interest_reserve_factor)), **not** capped at 1; reserved = OI in tokens x index.max (longs) / OI USD (shorts); pool = the side token's amount x min price (pure pools: half); only the side with the larger OI pays; the rate is constant between market updates (the state it depends on does not change) | Rate models and "only the larger side pays": https://docs.gmx.io/docs/trading/fees/ ("Borrow fees", "Rate models"). The usage definition is **not** in the docs; it was fitted on chain: all 103 markets polled every 30 s (two runs, 60 + 30 polls on 2026-12-08), measured rate = growth of the side's cumulative factor / growth of the borrowing clock between consecutive polls, predicted from the earlier poll's state. First version (OI USD / open-interest reserve factor for longs too, usage capped at 1): 134 / 144 within 2%. Corrected (reserved in both terms, no cap; an above-optimal market measured 3.36e-8/s, above its 100%-usage value 3.17e-8): **142 / 144** within 2%; the 2 left had an OI or pool change between the polls. The cockpit still prefers a **measured** rate (two market updates ≥ 60 s apart) and labels the model "≈". |
| Funding fee | amount = ceil(size_in_usd x Δ(funding amount per size) / 1e30) in collateral units; per-size entry of the side's pool for the collateral (long token / short token) | IDL constant `FUNDING_AMOUNT_PER_SIZE_ADJUSTMENT` = 1e10 (x `MARKET_USD_UNIT`); TradeEvents: size x Δ / `funding_fee_amount` = 1.000e30 (median of 259 closes and 255 liquidations). |
| Pure pools | In a pool with `is_pure` = 1 both collateral halves accumulate in `long_token_amount`; the per-collateral value is half | IDL doc of `Pool.is_pure`. Observed: fresh positions in SOL/USD[USDC-USDC] store exactly half of the market's entry; the entry grows at 2 x the funding factor while positions accrue 1 x (8 markets polled). |
| Funding rate | adaptive, evolved from the market's funding clock to now: imbalance = (\|OI long − OI short\| / total)^exponent (USD OI); above `funding_fee_threshold_for_stable_funding`, or when the larger side flipped, the signed factor moves toward the larger side paying by imbalance x `funding_fee_increase_factor_per_second` per second; below the decrease threshold it decays by the decrease factor; \|f\| ≤ max; nothing accrues while a side has no OI. The fee over [clock, now] is charged at the **end** rate. Payer cost = size x \|f\| per second; receiver income scaled by paying OI / receiving OI | https://docs.gmx.io/docs/trading/fees/ ("Adaptive funding", "Accrual and settlement": average of start and end rates since v2.2.1, the end rate before). On chain (same polls, per-collateral accrual of the paying side's funding amount per size x collateral price / 1e30, per second of funding clock): stored factor as-is **63 / 72** within 2% (some long-idle markets with the opposite sign), average of start and end 64 / 72, **end rate 72 / 72**; the model's next saved factor equals the stored one at the next update in 72 / 72. Per-position accrual over ≥ 1 h is ~1.0 x f (mode of 5,435 paying positions). |
| Projection | borrow and funding projected from the market's clocks to now (borrow at the measured or model rate, funding at the evolved end rate, converted to collateral tokens) | https://docs.gmx.io/docs/trading/fees/ ("accrues continuously"). |
| Close fee | size x order fee factor: positive-impact factor when closing reduces the long/short OI imbalance, else negative-impact factor; no user discount | https://docs.gmx.io/docs/trading/fees/ ("Open / close fees", 0.04% / 0.06% rule); factors from `MarketConfig`. Observed fees on liquidations: 0.9–6.0 bps of size (discounts lower it), so ours is the upper end. |
| Liquidation rule | collateral value + PnL − borrow − funding − close fee < max(min_collateral_value, size x min_collateral_factor_for_liquidation) | https://docs.gmtrade.xyz/about/trading ("collateral − losses − fees" below a % of size); https://docs.gmx.io/docs/trading/liquidations/ (threshold, `MIN_COLLATERAL_USD` floor, liquidation fee excluded). That the **close fee is included** is not stated in the docs: with it, 396 / 400 liquidation TradeEvents were below the threshold at execution (median 1.6 bps of size below); without it, 289 / 400 would have been above it, which a liquidation cannot be. |
| Price impact | not modelled | https://docs.gmx.io/docs/trading/liquidations/ ("Price impact in liquidations"): capped negative impact counts, capped by `MAX_POSITION_IMPACT_FACTOR_FOR_LIQUIDATIONS`. That cap (`max_position_impact_factor_for_liquidations`) is 0 in all 103 GMTrade markets (2026-12-08). A market with a non-zero cap gets a row note. |
| Market closed | while the index token's keeper price says `isOpen: false`, `market_closed_min_collateral_factor_for_liquidation` (when > 0) replaces the liquidation factor | https://docs.gmx.io/docs/trading/liquidations/ (off-hours `minCollateralFactorForLiquidation`); field in the IDL `MarketConfig`. Observed: the 4 of 300 liquidations that were above the normal threshold were below this one (self-check). |
| Linked collateral | collateral named `X` or `WX` on an `X` index (WSOL on SOL) moves with the price in the liquidation price, and so does the pending funding fee, which is owed in collateral tokens (amount = size x Δ per size / 1e30, the funding-fee row); borrow and close fees are USD; other volatile collateral is held at its current price | Keeper API `meta.name`; funding in collateral units from the TradeEvents (`funding_fee_amount` is a token amount, see Funding fee). Fixed 2026-12-08 after review: one WSOL-collateral SOL short had a liquidation price of ~339,000 with the funding held at its USD value and 162.0 now (mark 60.2), matching a hand calculation of ~162. 16 open positions had index-token collateral. |
| Distance | (mark − liq) / mark for longs, (liq − mark) / mark for shorts, mark = mid | Same definition as the other venues' rows (a move of the displayed mid price), so distances compare across venues. The rule itself is always checked on the side's price ([liquidation-side min / max]({L})): the liquidation price is a min price for longs and a max price for shorts, "Liquidated" means the rule fails at the keeper's current min / max, and the what-if slider runs on the side's price so its buffer is 0 exactly at the liquidation price. |
| Price age | older than 5 min → Unknown | Keeper API `heartbeatDuration` = 120 s. |

## Read path and RPC budget

| Step | Calls |
|---|---|
| Listing (per wallet, every 5 min, or Retry) | 1 `getProgramAccounts`: GMTrade program, `dataSize` 680, discriminator @0, owner @56, a 16-byte slice of `size_in_usd`. `/api/rpc` forwards exactly this shape, the slice pinned to offset 216 / length 16 (`packages/core/src/rpc/lendingScans.ts`), costs it as a scan (3 tokens + the per-IP scan budget) and caps the answer at 2 MB like every other call. |
| Refresh (every 20 s, visible tab only) | 1 `getMultipleAccounts` for all wallets: open positions + their Market accounts (known from the previous read; a second call only for a market not seen before; split per 100 keys). |
| Prices (same refresh) | 1 POST to `keeper-prod-api.gmtrade.xyz/graphql` for every token of the Store (no wallet, no mint list). Its origin is in the CSP `connect-src` (`lib/security/csp.mjs`). |

So a wallet costs 1 account read share + 1 price request share per refresh and 1 scan per 5 min. The Telegram worker
(`lib/alerts/gmtradeBatch.ts`, like the lending one) keeps each wallet's listing in its Redis store (`gmt:disc:<wallet>`,
re-listed after 10 min, at most 40 listings per run, 4 at a time, none after an RPC rate limit or past the run's time
budget), then reads every listed wallet in one batch: one `getMultipleAccounts` per 100 keys and one price request per
run. `/status` reads its wallet on its own.

## Self-check (2026-12-08)

GMTrade's web app shows liquidation prices only for a connected wallet, so nothing was compared with its display.
The checks use public behaviour only: real liquidation transactions and the program's own numbers in their events.
No constant was tuned to match; every rule above has its source or observation.

- **PnL**: our price PnL equals the program's `pnl` in **300 / 300** recent liquidations
  (`npx tsx scripts/gmtrade-selfcheck.ts --n 300`), and in 400 / 400 in the first analysis.
- **Liquidation rule**: at execution, 296 / 300 liquidated positions were below `max(min collateral value, size x
  min collateral factor for liquidation)` once the close fee is counted (72 / 300 without it). The 4 others (NVDA at
  21:00 and 14:30 UTC, USD/MXN at 22:07 UTC) were below the **market-closed** threshold (10% / 0.4% of size): the
  off-hours factor applies around market close / open, which the cockpit uses while the keeper says `isOpen: false`.
- **Liquidation price**: with the event's own borrow / funding fees and the higher close fee, 296 / 300 positions were
  executed at or past the price we compute (median 2.5 bps past, p95 9.2 bps, max 29.7 bps; the 4 exceptions are the
  market-closed ones). 14 of them, across 11 markets, both sides and USDC / WSOL / WGMX collateral, are a test fixture
  (`packages/core/test/fixtures/gmtrade/liquidations.json`): all executed 0.4–6.2 bps past our price.
- **Rates** (before → after the review fixes, market updates seen between 30 s polls): funding 63 / 72 → 72 / 72 within 2%, borrow model 134 / 144 → 142 / 144.
- **Forward check**: all ~7,100 open GMTrade positions were valued with the app's code 9 times over 25 min
  (19:35–20:00 UTC): none was computed as liquidatable while it was still open (closest 0.11%). Four of them were
  liquidated later (20:00–20:08 UTC; TSLA short x2, GMX short, SOL long): against the price we had computed 7–15 min
  earlier, they executed 0.9, 1.2 and 0.3 bps past it and 1.5 bps before it (the SOL long; fees accrued in those
  7 min and the user's fee discount are not in an old prediction). After the review fixes (2026-12-08 evening) the
  300-liquidation check gives the same figures: PnL 300 / 300, 296 / 300 executed at or past our price (median 2.4 bps).
- **Not checked**: GMTrade's own displayed liquidation price / PnL (needs a connected wallet), user fee discounts (we
  use the full close fee: liquidation prices are on the early side by up to ~2 bps of size / leverage), an off-hours
  liquidation predicted live, markets whose collateral is a different volatile token (held at its current price), and
  funding over intervals with several market updates (validated per update only).

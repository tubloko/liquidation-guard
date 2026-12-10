# Hyperliquid positions (2026-12-09)

Paste an EVM address (`0x` + 40 hex, any letter case; the app keeps it lowercase) and the cockpit reads that
Hyperliquid account's open perps positions: Hyperliquid's own liquidation price, distance on the mark price, risk
level, unrealised PnL, margin mode and leverage, Burn / h from the current funding rate, and an "If liquidated" line.
The rows join the same list as the Solana venues, so the Closest card, the summary, the phone view, the tab alerts and
the Telegram alerts pick them up. Code: `lib/address.ts`, `lib/hyperliquid/*` (api, wallet, rows, loader),
`lib/hooks/useHyperliquid.ts`, `lib/alerts/hyperliquidBatch.ts`; tests `test/hyperliquid.test.ts`; self-check
`scripts/hyperliquid-check.ts`.

**Actions (2026-12-10):** Add margin and Reduce, signed in the owner's EVM wallet: [docs/hyperliquid-actions.md](hyperliquid-actions.md)
(MetaMask / Rabby refuse Hyperliquid's order signatures, so they approve a one-time key; read that first). Each row also links the market's trade page; the
page header links the Hyperliquid explorer. Solana venues are never queried for an EVM address, and Hyperliquid is
never asked about a Solana wallet.

## Sources (official, read 2026-12-09)

| Topic | Page |
|---|---|
| Info endpoint, `clearinghouseState` / `metaAndAssetCtxs` / `perpDexs` (with `dex`) | https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint/perpetuals |
| `spotClearinghouseState`, `userAbstraction` | https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint/spot, …/info-endpoint |
| Rate limits: 1,200 weight / min / IP; `clearinghouseState`, `spotClearinghouseState`, `allMids` weight 2; other documented info requests weight 20 | https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/rate-limits-and-user-limits |
| Liquidations: mark price, maintenance margin, book first, partial above $100k, backstop below 2/3 of maintenance, no clearance fee, liquidation price formula | https://hyperliquid.gitbook.io/hyperliquid-docs/trading/liquidations |
| Margin tiers: maintenance = value × rate − deduction, rate = 1 / (2 × tier max leverage); table ids < 50 = one tier | https://hyperliquid.gitbook.io/hyperliquid-docs/trading/margin-tiers |
| Margining: cross vs isolated | https://hyperliquid.gitbook.io/hyperliquid-docs/trading/margining |
| Funding: paid hourly, `size × oracle price × rate`, longs pay when positive | https://hyperliquid.gitbook.io/hyperliquid-docs/trading/funding |
| Account modes: unified account, portfolio margin, standard; "individual perp dex user states are not meaningful" for unified / PM balances; `computeUnifiedAccountRatio` | https://hyperliquid.gitbook.io/hyperliquid-docs/trading/account-abstraction-modes |
| Portfolio margin liquidation: ratio > 0.95 | https://hyperliquid.gitbook.io/hyperliquid-docs/trading/portfolio-margin |
| HIP-3 (builder-deployed perps), per-dex backstop liquidator | https://hyperliquid.gitbook.io/hyperliquid-docs/hyperliquid-improvement-proposals-hips/hip-3-builder-deployed-perpetuals |

Terms (https://app.hyperliquid.xyz/terms, "last updated June 15, 2026") govern Hyperliquid Corp.'s web Interface. They
contain no clause about the public Info API, third-party display of its data or attribution. The relevant limits are
3.1.8 (no automated use that bypasses rate limits or disrupts the system) and 3.1.1 (no IP infringement): we pace every
request below the published limit, name Hyperliquid as the source in text only (no logo) and send users to Hyperliquid
for anything the sheet does not do. Since 2026-12-10 the app builds two actions (add margin, reduce-only orders) that the
user signs in his own wallet and his browser sends to Hyperliquid's API (docs/hyperliquid-actions.md). Restricted-person
rules (1.6) apply to trading on Hyperliquid: the account owner is bound by them whether he signs here or there; whether
offering the reduce action needs a geo notice is an open owner question.

### SDKs (reference only, not used)

- `hyperliquid-dex/hyperliquid-python-sdk` (official, MIT, pushed 2026-12-04): its `info.user_state(address, dex="")`
  is the same `clearinghouseState` POST.
- `nktkas/hyperliquid` (community TypeScript, MIT, pushed 2026-09-30).

Reuse vs own client: the app needs four unsigned read requests and their JSON. An SDK would add signing, websocket and
exchange code to the browser bundle for nothing; the own client (`lib/hyperliquid/api.ts`, ~250 lines with the
validating parsers and the weight limiter) is lazy-loaded only when an EVM wallet is on screen.

## Read path and budget

| What | Request | Weight | When |
|---|---|---|---|
| Positions, first perp dex | `clearinghouseState {user}` | 2 | every refresh (20 s, visible tab) |
| Positions, HIP-3 dexs the account uses | `clearinghouseState {user, dex}` | 2 each | every refresh |
| HIP-3 listing | `clearinghouseState` on every HIP-3 dex (10 on 2026-12-09) | 20 | first read, then every 5 min, or Retry |
| HIP-3 dex list | `perpDexs` | 20 | once per hour |
| Portfolio-margin flag | `spotClearinghouseState {user}` | 2 | every refresh |
| Funding, oracle price, margin tiers | `metaAndAssetCtxs {dex}` | 20 each | dexs with positions, at most once per minute |

A quiet account on the first dex only: 4 weight per refresh ≈ 12 / min, plus the listing ≈ 4 / min, plus market data
20 / min shared by all wallets. 20 such wallets ≈ 340 / min. The browser client paces itself at 600 / min (half the
per-IP limit) with a sliding window and treats HTTP 429 as an error for that wallet (last data kept, Retrying). Reads go
straight from the browser to `https://api.hyperliquid.xyz/info` (in the CSP `connect-src`), not through `/api/rpc`.

Telegram worker (every 5–15 min): per EVM subscription one `clearinghouseState` per used dex (no spot read: the
portfolio-margin flag changes only how a row is shown, alerts use the distance either way); the HIP-3 listing is kept
in the alert store (`hl:dex:<wallet>`, re-listed after 30 min, at most 20 listings per run, `perpDexs` once per run
only when a listing is due), one limiter per run at 1,000 / min. At the 300-subscription cap, all of them EVM, a quiet
run is ≈ 600 weight plus ≤ 420 for listings; wallets the run cannot reach in its 40 s budget are errors ("could not
read"), never "no positions".

## How each number is made

| Number | Rule | Source |
|---|---|---|
| Liquidation price | Hyperliquid's `liquidationPx` from `clearinghouseState`, as is. `null` = no price of this market alone liquidates the position: Safe, no distance (like Phoenix's "none"). | API field. Hyperliquid's own web app draws the position's "Liq. Price" line and the margin dialog's liquidation price from this same field (`r6(w.liquidationPx, szDecimals)`, "N/A" when null; app bundle `config-DlXJQAsZ.js` read 2026-12-09). |
| Mark | `positionValue / |szi|` of the same answer | Matches `metaAndAssetCtxs.markPx` read right after within 0.09% in 69 / 69 positions (time between requests). Hyperliquid liquidates on the mark price (docs: liquidations). |
| Distance | longs (mark − liq) / mark, shorts (liq − mark) / mark | Same definition as every other venue. |
| Cross | the price assumes the account's other positions stay where they are (a row note) | docs: "changes in unrealized pnl in other positions". |
| Unified account | `liquidationPx` already uses the account's whole balance of the collateral token | Recomputed below: margin available = spot balance − isolated margin − cross maintenance margin of every dex on that token. |
| Portfolio margin | rows keep Hyperliquid's per-market price, are marked Unverified and never shown as Safe (Watch and worse are shown and alerted); a note gives the portfolio margin ratio (liquidated above 95%) | docs: portfolio margin liquidates on the account ratio, which also moves with spot collateral and borrows. |
| HIP-3 | read on the dexs the account uses (listing every 5 min); market shown without its dex prefix, dex in the account line, id `hl:<dex>:<market>` | `clearinghouseState` with `dex`. |
| Burn / h | `szi × oraclePx × funding` of the current hour, + = paid ("≈ current rate") | docs: funding; checked against `userFunding` payments: −usdc = szi × oracle × rate. |
| Unrealised PnL | `unrealizedPnl` | API field. |
| If liquidated | book first, no fee, margin left returned; above $100k 20% at a time; only a backstop takeover (equity < 2/3 of maintenance) keeps the maintenance margin → "up to <maintenance margin at the liquidation price> penalty" (`packages/core/src/risk-core/liqCost.ts`) | docs: liquidations, margin tiers. |

## Checks

### Liquidation price recomputed from the published formula

`npx tsx scripts/hyperliquid-check.ts <addresses…>` recomputes every position with
`liq = price − side × margin_available / |size| / (1 − l × side)` (l at the tier of the liquidation price) from the
same answers. 8 public accounts from Hyperliquid's leaderboard (`stats-data.hyperliquid.xyz/Mainnet/leaderboard`; the
addresses are not kept anywhere in the repo), 69 positions on 2026-12-09 ~16:10 UTC: 1 standard account, 6 unified
accounts, 1 portfolio-margin account; 15 HIP-3 positions on `xyz`; cross and isolated.

- 59 recomputable: **54 equal to 0.001%**. The other 5 (one standard account: SEI, WIF, ALT, POPCAT, MELANIA shorts)
  differ by 4.5–10%, all with liquidation prices 1,500× to 60,000× the mark (distance > 150,000%), where the margin
  tier assumed at that price differs. The cockpit shows Hyperliquid's own value, so this does not reach the screen.
- 9 have no liquidation price (`null`), shown as "none" / Safe.
- 1 portfolio-margin position is not recomputed (different rule; shown as Unverified).

Excerpt (W = public account, not named):

| Wallet | Mode | Market | Side | Margin | Mark | Hyperliquid liq. price | Recomputed | Distance |
|---|---|---|---|---|---|---|---|---|
| W1 | unified | BTC | short | cross | 50,152.8 | 57,182.78 | 57,182.78 | 14.02% |
| W1 | unified | ETH | long | cross | 1,505.50 | 1,103.916 | 1,103.916 | 26.67% |
| W1 | unified | HYPE | long | cross | 62.929 | 41.75239 | 41.75239 | 33.65% |
| W2 | unified | BTC | long | isolated | 50,141.0 | 39,765.26 | 39,765.26 | 20.69% |
| W3 | unified | xyz:SP500 | short | cross | 7,253.30 | 8,485.201 | 8,485.201 | 16.98% |
| W7 | unified | xyz:AAPL | short | cross | 351.48 | 394.3200 | 394.3200 | 12.19% |
| W7 | unified | xyz:ORCL | long | isolated | 99.178 | 83.94585 | 83.94585 | 15.36% |
| W8 | standard | ETH | short | cross | 1,504.90 | 7,656.352 | 7,656.352 | 408.76% |

Screenshots (1440 px board, 390 px phone, dark) are kept outside the repo with the research notes.

### In the app

`node scripts/hyperliquid-screenshots.mjs --wallet <address>` against `next start`, 2026-12-09 ~21:50 UTC: each
Hyperliquid row as the page renders it, next to the `clearinghouseState` answer the page received (captured from its
own network traffic) and a fresh read a few seconds later. 9 positions in 2 public accounts (W1 and W7 above): the
liquidation price on screen equals Hyperliquid's value in **9 / 9** (to its display precision), and so does the
distance; the fresh read differs by up to 0.07% for cross positions (other positions' PnL moved in the meantime) and
not at all for the isolated one.

| Wallet | Market | Side | Margin | Liq. price (app) | liquidationPx (answer used) | Distance (app) | Distance (answer) | liquidationPx (seconds later) |
|---|---|---|---|---|---|---|---|---|
| W1 | BTC | short | cross | $57,306.79 | 57306.79 | 14.2% | 14.2% | 57298.22 |
| W1 | ETH | long | cross | $1,102.17 | 1102.171 | 27.0% | 27.0% | 1102.190 |
| W1 | HYPE | long | cross | $41.665 | 41.66482 | 34.0% | 34.0% | 41.67161 |
| W7 | xyz:AAPL | short | cross | $392.014 | 392.0139 | 11.7% | 11.7% | 392.0406 |
| W7 | xyz:GOOGL | long | cross | $247.527 | 247.5265 | 12.5% | 12.5% | 247.6000 |
| W7 | xyz:ORCL | long | isolated | $83.946 | 83.94585 | 15.6% | 15.6% | 83.94585 |
| W7 | BTC | short | cross | $61,754.77 | 61754.77 | 23.0% | 23.0% | 61728.10 |
| W7 | xyz:ANT | short | cross | $155.098 | 155.0977 | 29.8% | 29.8% | 155.0039 |
| W7 | ZEC | short | cross | $1,105.28 | 1105.284 | 44.8% | 44.8% | 1105.012 |

### Alert lines

Hyperliquid sends a position to the book as soon as its mark crosses; the mark we read is the one it liquidates on.
Liquidation speed itself was not measured. The question for the line is how far the price can move between two checks
plus the time to act. Largest adverse move within 30 minutes on Hyperliquid's own 15-minute candles (`candleSnapshot`,
5,000 candles ≈ 52 days to 2026-12-09, both directions; same script, `--moves`):

| Market | p99 | p99.9 | max |
|---|---|---|---|
| BTC | 2.15% | 4.27% | 12.04% |
| ETH | 2.26% | 4.87% | 10.20% |
| SOL | 2.19% | 4.13% | 13.64% |
| HYPE | 2.80% | 4.73% | 8.80% |

These agree with the Binance figures in `docs/alerts.md` (SOL 4.57%, ETH 4.65%, BTC 3.46% at p99.9). So Hyperliquid
gets the perps line: Watch 10%, Danger 5%, Imminent 2.5%; Danger covers a late 30-minute check at p99.9.

## Not supported (this step)

- Actions beyond add margin and reduce (docs/hyperliquid-actions.md): no new orders, no TP/SL, no withdrawals.
- What-if slider: Hyperliquid rows are not in it (the cross model would need the whole account); the What-if card is
  left off the board when only EVM wallets are on screen, like the Solana venues' cards.
- Spot balances, HyperCore borrow / lend, vault equity, sub-accounts as a group (each sub-account is its own address
  and can be added like any wallet).
- Portfolio margin: the ratio is in the row note, not modelled as a distance.
- Outcome markets and spot.

## Not verified

- Hyperliquid's web app shows positions only for a connected wallet, so our numbers were not compared with its screen
  pixel by pixel; the parity rests on reading the same API field the app renders (bundle above) and on the formula
  recomputation.
- Liquidation speed and the share of backstop takeovers (the "up to" penalty is the worst case, not a measured average).
- HIP-3 dexs whose collateral is not USDC (e.g. a USDT-quoted dex): their USD values are shown at 1:1.
- Accounts in the discontinued "DEX abstraction" mode (docs warn HIP-3 cross margin behaves unintuitively there).

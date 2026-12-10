# Liquidation history per wallet and the live liquidations feed

2026-12-10, branch `feat/liq-history`. Two features on one event decoding:

1. **Liquidation history** of a wallet: an opt-in card (`liqhist`, components/cards/LiqHistoryCard.tsx) with
   "Liquidated N× · $X penalties" over 90 days and one row per liquidation (date, venue + source, market, side, size,
   penalty, move from entry, explorer link). On the Everything preset; elsewhere it waits in "More cards" (desktop and
   phone). Share copies `/w/<wallet>?card=liquidations`, which deals the card and opens the board (not the phone view).
2. **Latest liquidations** on `/map/<symbol>`: a compact strip under the market numbers (this market or All; 24 h count,
   size and penalties; the newest 8), and `GET /api/v0/liquidations/recent` (same envelope, limit and terms as the
   levels API). Who-agnostic: no wallet, account or transaction.

Code: `lib/liqHistory/` (types, txjson, one decoder per venue, wallet.ts = per-wallet reader, feed.ts = feed file),
`packages/core/src/rpc/historyCalls.ts` (proxy allow-list), `scripts/liq-feed.ts` (collector), `lib/publicApi/liquidations.ts` +
`app/api/v0/liquidations/recent/route.ts`, `components/map/LiqFeedStrip.tsx`. Tests: `test/liqHistory.test.ts`
(fixtures `test/fixtures/liq-history/transactions.json`, recorded and scrubbed by `scripts/record-liq-fixtures.ts`).
Check against real wallets: `scripts/liq-history-check.ts --wallets <local file>` (prints no address).

## Reuse check (before building)

| Candidate | What it covers | Verdict |
|---|---|---|
| Jupiter Perps API (`perps-api.jup.ag`) | per-wallet trade history is not in Jupiter's developer docs; licence: no re-serving of Jupiter API content (liq-radar rules) | not used: the event is on chain and exact |
| Phoenix | docs.phoenix.trade has no liquidation history endpoint and no liquidation event rule (docs/liq-cost.md) | skipped |
| Hyperliquid Info API | `userFillsByTime` (fills carry `liquidation { liquidatedUser, markPx, method }`), `userNonFundingLedgerUpdates` (`liquidation` delta for backstop takeovers); docs: info-endpoint, websocket types `WsFill` / `FillLiquidation` / `WsLedgerLiquidation` | used, per wallet; it has no market-wide liquidation list, so Hyperliquid is not in the feed |
| GMTrade public indexer (`gmx-solana-sqd.squids.live/.../graphql`) | `tradeEvents` with `user` and `feesLiquidationFeeAmount_gt` filters; decoded TradeEvents (docs/gmtrade.md compared three byte for byte) | used (per wallet: one request; feed: one request per run); terms of the indexer not found: unverified |
| Third-party liquidation aggregators (e.g. the one in K055) | secondary, opaque | not used |
| keeper-solana-live decoders (kamino, marginfi, jlend) and the 2026-12-09 liq-cost scripts | log regexes (Kamino), the marginfi IDL 0.1.12 events, the vaults IDL events | ported (read-only) |
| Solana `logsSubscribe` streaming | complete coverage, but needs a long-running process | not used: the collector runs in the 10-min snapshot job |

## Decoders (pure; `lib/liqHistory/*`)

| Venue | Where the liquidation is | Size | Penalty | Source label |
|---|---|---|---|---|
| Jupiter Perps | `LiquidateFullPositionEvent` (Anchor event CPI: inner instruction of the Perps program, tag `e445a52e51cb9a1d` + sha256("event:LiquidateFullPositionEvent")[..8], 362 bytes; field order from the program IDL) | `positionSizeUsd` | `liquidationFeeUsd` (collateral − loss − close fees, kept by the program) | chain event |
| Kamino | `liquidate_obligation_and_redeem_reserve_collateral(_v2)` (account 1 = obligation, 5 = repay mint, 8 = withdraw mint) + klend's log lines (`Borrow: SYM amount: raw value: USD`, `… liquidation bonus: N bps, liquidation amount (rounded): raw`) | raw × the borrow's USD / raw at the refresh before | repaid × bonus | chain log |
| marginfi | receivership: `LiquidationReceiverEvent` (seized USD, repaid USD) + the account's `LendingAccountWithdraw/RepayEvent` mints; classic: `LendingAccountLiquidateEvent` (token balances only) | repaid USD (classic: not valued) | seized − repaid (classic: not valued) | chain event |
| Jupiter Lend | `liquidate` (account 4 = vault config, 6 / 7 = supply / borrow mint) + `logLiquidate { colAmount, debtAmount }` | debt raw ÷ decimals (from the tx's token balances) × price (stablecoins 1, SOL at the lending snapshot's on-chain SOL price ≤ 6 h old, else not valued) | repaid × vault penalty (VaultConfig u16 @22) | chain event |
| GMTrade | indexer `tradeEvent` with a liquidation fee | `beforeSizeInUsd` / 1e20 | liquidation fee × collateral min price | indexer |
| Hyperliquid | own fills with `liquidation.liquidatedUser` = the account (grouped by L1 hash + coin); ledger `liquidation` deltas | Σ px × sz | market: the fills' trading fees (no liquidation fee, margin left stays); backstop: the ledger's account value, once per takeover | venue API |

"Move from entry" (perps): execution price / entry price − 1 (Jupiter: event `price` / `positionPrice`; GMTrade:
execution price / (size USD / size tokens)).

## Per-wallet reads and budget (`lib/liqHistory/wallet.ts`)

Window 90 days. Solana wallet, through the user's own RPC or `/api/rpc`:

| Step | Calls |
|---|---|
| Jupiter Perps | 1 `getMultipleAccounts` (the 12 position PDAs), 1 `getSignaturesForAddress` (limit 1000) per existing PDA, `getTransaction` for the newest 40 successful |
| Kamino | 1 `getProgramAccounts` (obligations, keys only; the existing lending shape), 1 signatures call per obligation, newest 30 transactions |
| marginfi | 1 `getProgramAccounts` (main-group accounts), 1 signatures call per account, newest 30 transactions |
| GMTrade | 1 indexer POST (from the browser; CSP `connect-src` lists the origin) + 1 `getMultipleAccounts` (market names) |
| Hyperliquid (0x) | `userFillsByTime` pages of 2,000 (≤ 5) + 1 `userNonFundingLedgerUpdates`; booked as 120 and 40 weight in the limiter |

So ≤ ~115 RPC calls per Solana wallet (2 in flight), cached for 10 min in the tab. `/api/rpc` forwards exactly these
shapes (`packages/core/src/rpc/historyCalls.ts`: one address with limit ≤ 1000 and optional `before`; one signature, `encoding:
"json"`, `maxSupportedTransactionVersion` 0 or 1) and charges each a token from a history bucket per IP and Edge instance
(150 burst, 0.5/s) on top of the general one (60 burst, 2/s). Measured on 2026-12-10 against mainnet (Node, same code): 17–49 calls and
0.4–3.1 s per Solana wallet (Kamino borrower: 1 + 2 + 2 + 12; Jupiter trader: 1 + 2 + 6 + 40), 2 Info requests and
< 1.5 s per Hyperliquid account. A rate-limited discovery scan (the cockpit's own discovery shares the per-network
scan budget) is retried after 4, 10 and 20 s.

Coverage is shown, never hidden: "Jupiter Perps: latest 40 of 1,334 transactions checked" when a venue has more. Not
covered: Kamino obligations and marginfi accounts closed since (discovery lists existing accounts only), Jupiter Lend
(a liquidation absorbs a tick range and never touches the position), Phoenix.

## Feed (`scripts/liq-feed.ts` → `liquidations/recent.json`)

Runs after the map and lending steps of the snapshot workflow (both copies: `.github/workflows/snapshot.yml` and
`ops/kroklabs-data/`), fail-soft, `--budget-s 300`. Per venue from the last block time read (first run: 10 min; a gap
is capped at 6 h):

| Venue | Read | Calls per 10 min (measured 2026-12-10, calm day) |
|---|---|---|
| Jupiter Perps | Position accounts closed or re-opened since: `getProgramAccounts` per 256-s window (memcmp on `updateTime` bytes 1..7 with `sizeUsd` = 0, and on `openTime` bytes 1..7; 16-byte slice), then per position `getSignaturesForAddress` (limit 8) + `getTransaction` of its successful transactions in the window (before the re-open) | 6 GPA + ~40 positions, ~2 transactions each (scanning the program instead: ~260 transactions) |
| Kamino | program signatures since, successful only, every transaction decoded (cap 400 per run) | 1 + ~200 |
| marginfi | same | 1 + ~50 |
| Jupiter Lend | same, + 1 `getMultipleAccounts` for vault penalties | 1 + ~10 |
| GMTrade | indexer, + 1 `getMultipleAccounts` for market names | 1 + 1 |

Public endpoint first (400 ms apart, ~40 calls per method per 10 s is its limit), the optional `LIQ_FEED_RPC_URL`
secret when it refuses. Measured: a 10-min first run 133.6 s (310 transactions; the public endpoint was rate-limiting
this machine, so most went to the private one); the next incremental run 26.6 s (61 transactions).

File: `{ version: 1, generatedAt, venues: { <venue>: { scannedTo, runs: [{ at, from, to, listed, checked }] (≤ 150),
error? } }, events: [...] }`, events newest first, ≤ 60 per venue, ≤ 7 days old, each `{ id, venue, time, market,
side?, sizeUsd, penaltyUsd, move?, kind, source }`. `id` = first 16 hex of sha256(signature + index): enough to
deduplicate, no signature or account in the file; the workflow's address check refuses any 32+ base58 string. The
strip and the API say when a venue's 24-h coverage (decoded / listed) is below 98%.

Next to it the collector writes `liquidations/series.json`: 10-min totals (count, USD size) per scope for the market
pulse, 8 days, every new event counted before the per-venue cap drops it (lib/pulse/series.ts, docs/market-pulse.md).

## Before / after release

- Now (branch only): the card works on any deployment of this branch (it reads chain and the venues directly); the strip
  is hidden and the API answers 503 until `liquidations/recent.json` exists under `NEXT_PUBLIC_DATA_BASE_URL`.
- After the merge to `main` (and the snapshot workflow running from it, in this repo or `kroklabs-data`): the
  collector writes the file every ~10 min; the strip and the API fill within one run. Optional secret
  `LIQ_FEED_RPC_URL` in the data repo.

## Accuracy checks (2026-12-10)

- Decoders vs the keeper research's independently measured numbers: marginfi receivership penalty = seized − repaid
  113.698 / 409.184 (k149_exact_v2: same to 1e-9); Jupiter Lend reward / repaid = vault penalty 3% (k053 l2_events),
  repaid from the event 0.05–0.1% above the research's transfer amounts (event `debtAmount` vs token transfer);
  Jupiter Perps liquidation fee = the 2026-12-09 liq-cost event values exactly; Kamino bonus bps and repaid from the
  same log lines as the 60-event liq-cost check.
- Per wallet against real wallets found through chain events (addresses kept outside the repo): 2 Jupiter Perps
  traders (4 and 3 liquidations found, each also in the 2026-12-09 event scan), 2 Kamino borrowers (12 and 24
  liquidations, each repaying ~10% of the debt left, as the close factor says), 1 marginfi borrower (13 receivership +
  4 classic rows), 3 Hyperliquid accounts found via HLP's liquidator fills (2 backstop takeovers: $845.10 = the ledger
  account value; market liquidations with fees 0.045% of size).
- Feed vs a full program scan (Jupiter Perps, 30-min window, 598 program transactions decoded one by one): 3 / 3
  liquidations found by the closed / re-opened position scan, same times. The first version (closed positions only)
  missed 1 of 2 in a 20-min window: the owner had re-opened the position; fixed by the openTime scan.
- Local runs against mainnet (2026-12-10): 10-min run 133.6 s, incremental run 26.6 s; a 2-h backfill (`--first-min
  120`) 1,498 s, 3,340 transactions: 57 Jupiter Perps and 21 GMTrade liquidations, 0 on Kamino (2,254 of 2,281
  transactions decoded), marginfi (673) and Jupiter Lend (131) in those 2 h.
- Scrubbing: every fixture decodes to identical numbers before and after (`scripts/record-liq-fixtures.ts` fails
  otherwise).

## Not verified

- GMTrade indexer terms (no terms page found); its completeness against chain.
- Kamino rows when several borrows share a symbol-less mint (the leg is matched by symbol; one borrow is unambiguous).
- marginfi classic liquidations are not valued (the event has token amounts only).
- Jupiter Perps per-wallet coverage for very active traders (the newest 40 transactions can be under a day).
- Feed coverage on volatile days (the per-run cap is 400 transactions per program; the coverage line shows any gap).
- A Jupiter position liquidated, re-opened and closed again within one window is found only if its liquidation is among
  the position's 8 latest transactions.

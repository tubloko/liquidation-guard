# Per-wallet borrow positions (Kamino, marginfi, Jupiter Lend)

The cockpit reads every watched wallet's own borrow positions and shows them in the **Borrow positions** card, in
**Closest to liquidation**, in the wallet summary and the Wallet groups list, in the in-tab alerts and in the Telegram
alerts. Code: `packages/core/src/lending/wallet.ts` (discovery and the batched read), `lib/lending/loader.ts` (scheduling),
`lib/lending/rows.ts` (rows, card state, alert items), `packages/core/src/rpc/lendingScans.ts` (what `/api/rpc` forwards).
The liquidation rules and decoders are the ones the market-wide lending levels use (`docs/lending-levels.md`).

| Protocol | Scope | Rule (liquidatable when) | Prices |
|---|---|---|---|
| Kamino | every klend market (main market checked below) | borrow-factor-adjusted debt ≥ Σ deposits × liquidation threshold (elevation group: its threshold, borrow factor 1) | each reserve's **Scope** price chain, as `refresh_reserve` writes it before a liquidation; the cached reserve price only when the chain does not resolve |
| marginfi | main group | Σ liabilities × (price + conf) × maint. liability weight ≥ Σ assets × (price − conf) × maint. asset weight (e-mode, isolated = 0) | each bank's own oracle setup |
| Jupiter Lend | vault types 0 / 1 | tick ratio > debt per collateral × liquidation threshold | the two mints' Kamino main-market Scope prices (not Jupiter Lend's own oracle, see parity) |

## What a row says

- **Collateral / Debt**: legs with amounts and USD at the protocol's prices.
- **Health** = weighted collateral / weighted debt under the protocol's rule (1.00 = the threshold); Kamino and
  Jupiter Lend also show LTV against the liquidation LTV / threshold; marginfi shows maintenance assets / liabilities.
- **Liq. SOL price / Distance**: the SOL price at which the rule is met when SOL and its LSTs move together and
  everything else holds (`packages/core/src/lending/exposure.ts`), and that move as a % of the protocol's own SOL price. Honest
  states instead of a number: *past the threshold now* (liquidated), *no SOL trigger* (SOL legs on both sides or debt
  covered by non-SOL collateral), *SOL does not move it* (no SOL leg), *JLP leg* (JLP's SOL share is not modelled),
  *unpriced* (a leg without an on-chain price here), *in liquidation* (Jupiter Lend tick already liquidated). Rows
  without a SOL distance show their **health buffer**, labelled as such, never as a SOL move (definition below).

### Health buffer (the same meaning on every protocol)

**buffer = 1 − weighted debt / weighted collateral**, both at the protocol's *liquidation* threshold and its own
prices (= 1 − 1/health): the fraction by which the weighted collateral value can fall, with the debt unchanged,
before the position becomes liquidatable. 0 % = at the threshold; 5 % = collateral can lose 5 % of its weighted value.

| Protocol | weighted debt | weighted collateral |
|---|---|---|
| Kamino | Σ borrow value × borrow factor (1 in an elevation group) | Σ deposit value × liquidation threshold (the group's in an elevation group) — Kamino's "unhealthy borrow value" |
| marginfi | L = Σ liabilities × (price + conf) × maintenance liability weight | A = Σ assets × (price − conf) × maintenance asset weight (e-mode boost, isolated = 0) |
| Jupiter Lend | the tick debt (supply × ratio(tick), before dust) × debt price | collateral value × the vault's liquidation threshold |

The row's "Health buffer" column and the alert use this same number.
- **Price age**: the oldest price a row uses (Kamino Scope / cached reserve price, each marginfi bank's Pyth or Scope
  oracle, the Kamino prices of a Jupiter Lend vault) is shown on the row as "stale price · 4 min old" past 2 min.
  Past **5 min** a row is never Safe (Unknown; Watch / Danger / Liquidated stay); past 30 min it is Unknown. (marginfi's
  Pyth push feeds were measured up to ~5 min between updates, p90 ~4 min, so a tighter bound would flag normal rows.)
- **Unknown, never Safe**: an unpriced leg, or lending reads failing for more than 60 s (old numbers kept, risk Unknown).
- Jupiter Lend rows say on the row (visible on phones) that they are priced with Kamino oracle prices, not Jupiter
  Lend's own (±0.3 %).
- A protocol that cannot be read for a wallet is named in the card ("marginfi could not be read for 1 of 2
  wallets"), in Closest and Summary; with nothing to show the card is an error, never "No borrow positions".
- A list that could not be re-read keeps the previous one and says so ("Kamino position list may be out of date …
  listed 12 min ago"). A rate-limited scan is not a failure: the wallet is "still listing" (the card notice; the
  headline never reads Safe meanwhile) and is listed at the next refreshes, oldest list first.

Closest to liquidation (and each wallet's "closest" in Wallet groups) takes a borrow position when its binding
metric is smaller than every perps distance: its SOL move, or, when SOL does not trigger it, its health buffer
(shown as such), so a hedged loop in Danger never sits under a Safe headline. Alerts
(in-tab and Telegram) use the user's one % threshold on the binding metric: the SOL move to the threshold when a SOL
price triggers the position ("4.1% SOL move to liquidation"), else its health buffer ("health buffer 3.8%"; owner
decision 2026-12-08), and "at or past its liquidation price" once past it. One id per position whatever the metric
(switching metric while below the line does not alert again), the same 60 min dedupe and one "recovered" message. A Telegram alert links to `/w/<wallet>?pos=kamino:<obligation>` (or `marginfi:` /
`jlend:`); the cockpit highlights the row in Borrow positions.

## Reuse decision (2026-12-08)

Acceptance case: one watched wallet's Kamino, marginfi and Jupiter Lend positions, refreshed every 20 s in the
browser through `/api/rpc` or the user's own RPC, `script-src 'self'`, no wallet address sent to a new third party,
numbers matching the protocol's own within a stated tolerance.

| Option (inspected 2026-12-08) | Covers | Gaps for the acceptance case |
|---|---|---|
| `@kamino-finance/klend-sdk` 14.0.1 (MIT, 14.1 MB unpacked; @solana/kit 8.3, anchor 0.28, scope / farms / kliquidity SDKs, axios, decimal.js) | obligations by owner (gPA), refreshed stats | bundle weight and a second Solana stack (kit) next to web3.js 1.x; its RPC calls are not the proxy's allow-listed shapes; adds nothing our parity-checked decoder lacks except Scope pricing, added here in ~30 lines |
| Kamino API `api.kamino.finance /kamino-market/<m>/users/<owner>/obligations` | refreshed stats per obligation | sends each watched address to Kamino; used only as the parity reference |
| `@mrgnlabs/marginfi-client-v2` 6.4.2 (MIT, 6.1 MB; anchor 0.30, switchboard on-demand, pyth receiver) and its successor `@0dotxyz/p0-ts-sdk` 2.12.0 (27.8 MB) | accounts by authority, health | same bundle / proxy issues; our decoder already matches the program's own `pulse_health` |
| `@jup-ag/lend` 1.0.0 (MIT, 2.2 MB; anchor, spl-token, axios) | PDA seeds (vault config / state / metadata, position, tick), tick math, oracle price via a **simulated** view call | no per-user position discovery (only the HTTP API `lite-api.jup.ag/lend/v1/borrow/positions?users=`); the oracle view needs `simulateTransaction`, which `/api/rpc` forwards only for the add-collateral transaction |

**Decision: our decoders**, plus three additions: per-wallet discovery, Scope pricing of Kamino reserves, and Jupiter
Lend PDAs with the SDK's seeds (`packages/core/src/lending/wallet.ts`, seeds read from `@jup-ag/lend` 1.0.0
`dist/shared/lend.cGbsjMF-.mjs`). No package added, no new `connect-src` origin (CSP unchanged), no address to a new
third party. The SDKs and APIs are used only as references in `scripts/lending-wallet-parity.ts`.

## RPC budget

Discovery (per wallet, every 5 min, or on Retry; wallets one after another):

| Protocol | Calls |
|---|---|
| Kamino | 1 × `getProgramAccounts` klend, `dataSize` = Obligation, owner `memcmp` @64, keys only |
| marginfi | 1 × `getProgramAccounts`, `dataSize` = Account, group @8, authority @40, keys only |
| Jupiter Lend | 1 × `getTokenAccountsByOwner` (SPL Token, 72-byte slice); if it holds amount-1 tokens not seen before: 1 × `getMultipleAccounts` of those mints, then 1 × `getProgramAccounts` (Position discriminator, mint @14, keys only) per bare NFT mint (supply 1, 0 decimals, no authorities). A mint's answer is kept for the tab. More than 12 candidates: Jupiter Lend is reported as failed for that wallet. |

Measured on the public endpoint 2026-12-08: owner-filtered scans 70–170 ms; typical discovery 3–6 calls per wallet
(28 sampled wallets: 2–4 gPA + 1 token-accounts call, up to 10 gPA for a wallet holding several NFTs).

Refresh (every 20 s, only while the tab is visible, never more often than the perps positions; after a hidden
tab is shown again only if the last refresh is ≥ 20 s old): **one `getMultipleAccounts` per 100 keys for ALL
wallets together** — their obligations / accounts / positions plus reserves, markets, the Scope price feeds (≤ 2
accounts of 28.7 KB), banks, bank oracle accounts, vault accounts and ticks. Keys needed last time are requested up
front, so a second round happens only when a position moved into a new reserve, bank or vault (cold start: 2–4
rounds). Plus, only when a Jupiter Lend position exists, the main-market reserve list once per 30 min
(`getProgramAccounts`, 58 × 32-byte slice). The card's footer shows the last refresh's calls.

`/api/rpc` forwards `getProgramAccounts` / `getTokenAccountsByOwner` **only** in these exact shapes (program, filter
list, one address-shaped value where a wallet or mint goes, base64, a slice of at most 72 bytes; `packages/core/src/rpc/lendingScans.ts`,
tested), so it cannot be used to download program state or scan any other program. A scan costs 3 tokens of the
per-IP bucket (a read 1, a transaction 5; the cost is taken from the parsed method, so JSON escapes do not lower it)
and one token of a separate per-IP scan budget: 30 at once, then 15 per minute (per Edge instance). Worst case per
IP and instance: 45 scans in the first minute, 15 per minute after. Any upstream answer over 2 MB is refused (413,
not buffered, not retried on the next upstream), e.g. the token accounts of an address that owns thousands. The Telegram worker reads on the server's own RPC (`SOLANA_RPC_URL`,
else the public endpoint), see below.

### Telegram worker (`/api/alerts/run`, every 5–15 min)

`lib/alerts/lendingBatch.ts` + `runAlerts`: each lending RPC call has an 8 s limit, each wallet's whole read 15 s;
wallets are read 4 at a time; nothing new starts after 40 s (maxDuration 60 s) and the start rotates
(`alerts:cursor`), so the wallets left over are the next run's first. Discovery results are kept in the alert store
(`lend:disc:<wallet>`, 24 h) and repeated when older than 10 min, at most 40 wallets per run (oldest first); then one
batched read of all the run's wallets. A wallet not listed yet is an error for that run, never "no positions".
Lending calls per run, estimated from the code (not measured on the deployment):

| Subscriptions (= wallets) | Listing scans | Batched account reads | Note |
|---|---|---|---|
| 10 | 0 within 10 min of the last listing, else 30–60 | 2–4 `getMultipleAccounts` | |
| 300 | ≤ 40 wallets × 3–6 = 120–240 | ~10–15 (accounts ~6–9 calls, shared reserves / banks / oracles 2–4) | each wallet re-listed about every 8 runs (lists up to ~1–2 h old); how many wallets one run gets through is bounded by the perps reads (1 `getMultipleAccounts` + 2 HTTP per wallet, 4 at a time within 40 s): not measured |

## Parity (2026-12-08, `scripts/lending-wallet-parity.ts`, public endpoint)

Wallets sampled at spaced ranks of each protocol's borrowers, read with the app's own path (discover +
readWallets), against the protocol's numbers at the same moment. Rows numbered; no address kept. Pass bars were
fixed before the run.

**Kamino** vs Kamino's API (refreshedStats), bar: |LTV diff| ≤ 0.002, |liq. LTV diff| ≤ 0.002, SOL liq. price within
0.2 % of the API-implied one. 12 obligations in two runs (debt < $1k to $10k–100k, 1–3 collateral and 1–3 debt
legs): **12 PASS**; LTV diff ≤ 0.0002, liq. LTV diff 0.0000, SOL liq. price diff ≤ 0.031 %. Before Scope pricing,
with each reserve's cached price, 1 of 8 failed (deposits +0.14 %, SOL liq. price −0.47 % with a 6.6-min-old reserve
price): that is why the per-wallet view prices with Scope.

**Kamino, other markets** (`--only kamino-other`, 2026-12-08): the 3 largest non-main markets by obligations with
debt (~1,500 each), 4 positions per market, same bar on LTV and liquidation LTV (none of the sampled positions had a
SOL trigger: JLP legs and non-SOL pairs, debt < $1k to $10k–100k): **12 PASS**; deposits, debt, LTV and liquidation
LTV all equal to Kamino's API (diff 0.0000). These rows stay labelled "not parity-checked" in the card until the
owner removes the label.

**marginfi** vs the program (simulated `lending_account_pulse_health`, nothing signed or sent), bar: A and L
within 0.3 %. 12 accounts (Pyth push, PythLST, PythMSOL, Fixed; SOL-down / SOL-up / hedged / no SOL leg): **12 PASS**;
A within 0.051 %, L within 0.038 %, health ratio identical to 3 decimals in 11 of 12 (1.0812 vs 1.0808 in one).

**Jupiter Lend** vs `lite-api.jup.ag` amounts and its oracle, bar: liquidation collateral price (debt per
collateral) within 0.3 % of the API amounts, SOL liq. price within 0.5 % of the one implied by Jupiter Lend's
oracle. 12 positions (SOL/USDC, SOL/USDT, SOL/USDG, SOL/EURC, JupSOL/SOL, JLP/USDC, JLP/USDG): **12 PASS**; liq.
collateral price within 0.053 %, debt within 0.059 %, SOL liq. price within 0.071 % of Jupiter Lend's own oracle
(our Kamino Scope price vs JL oracle: ≤ 0.071 % on SOL vaults, 0.13 % on JLP vaults, which are not placed on the
SOL axis anyway).

Tests (`test/lendingWallet.test.ts`, `test/lendingLoader.test.ts`) replay the recorded lending fixtures through the
per-wallet path with synthetic owners: the same liquidation prices and debts as the market-wide decoders, the
recorded protocol ratios, discovery by owner only, one `getMultipleAccounts` on a warm refresh, Unknown on stale or
unpriced, failures per protocol.

## Not verified / limits

- Sample sizes are small and mostly small borrowers (largest checked: Kamino $10k–100k, Jupiter Lend $1k–10k);
  whales were checked for the shared decoders in `docs/lending-levels.md`, not through this path.
- Kamino markets other than the main market: 12 positions in the 3 largest passed (above), but no SOL-triggered one
  was in that sample and the smaller markets were not checked; the rows carry a visible "not parity-checked" label
  (with the reason, also on phones).
- Browser check (2026-12-08, local `next dev` only, not the deployment): one public Kamino borrower opened at
  `/w/<wallet>` read through the local `/api/rpc` (3 discovery scans + 3 account reads on the cold start) and showed
  the same LTV / liquidation LTV, deposits and debt as Kamino's API (57.6 % / 80 %, $41.8k / $24.1k); the server path
  (`statusText`) printed the same position. The card at 375 px (design preview, synthetic rows): stacked rows, no
  horizontal scroll. The deployed `/api/rpc` and its `SOLANA_RPC_URL` upstream were not exercised.
- A `SOLANA_RPC_URL` provider may refuse `getProgramAccounts` on klend / marginfi even with filters; then discovery
  fails per protocol (shown) and the public endpoint is tried by `/api/rpc` only on HTTP-level failures.
- Not modelled: Kamino obligation orders / autodeleverage, marginfi Kamino-wrapped banks' same-slot refresh, Jupiter
  Lend branches of liquidated ticks, LST depegs, JLP's SOL share; Jupiter Lend uses Kamino prices, not its oracle.

## Owner decisions (2026-12-08, «Так, обидва»)

1. Positions without a SOL trigger (hedged, no SOL leg, JLP) alert on their health buffer with the same % threshold.
2. Kamino markets other than the main market stay in the card, each row labelled "not parity-checked" until the owner
   removes the label.

# Per-wallet borrow positions (Kamino, marginfi, Jupiter Lend)

> Public notes for `@kroklabs/core`, from the Krok Labs app's documentation (2026-12-08, published 2026-12-10). Parts
> that only concern the app (cards, alerts, scheduling, its RPC gate and server worker) are left out. Paths are this
> repository's.

Reads a wallet's own borrow positions and computes, per position, health, health buffer, the SOL price that liquidates
it and the distance to it. Code: `src/lending/wallet.ts` (discovery and the batched read, I/O injected),
`src/lending/exposure.ts`, the decoders in `src/lending/{kamino,marginfi,jlend}.ts`, and the allow-listed scan shapes
in `src/rpc/lendingScans.ts`. The liquidation rules and decoders are the ones the market-wide lending levels use
([lending-levels.md](lending-levels.md)). Tests: `test/lendingWallet.test.ts`.

| Protocol | Scope | Rule (liquidatable when) | Prices |
|---|---|---|---|
| Kamino | every klend market (main market checked below) | borrow-factor-adjusted debt ≥ Σ deposits × liquidation threshold (elevation group: its threshold, borrow factor 1) | each reserve's **Scope** price chain, as `refresh_reserve` writes it before a liquidation; the cached reserve price only when the chain does not resolve |
| marginfi | main group | Σ liabilities × (price + conf) × maint. liability weight ≥ Σ assets × (price − conf) × maint. asset weight (e-mode, isolated = 0) | each bank's own oracle setup |
| Jupiter Lend | vault types 0 / 1 | tick ratio > debt per collateral × liquidation threshold | the two mints' Kamino main-market Scope prices (not Jupiter Lend's own oracle, see parity) |

## What a position says

- **Collateral / Debt**: legs with amounts and USD at the protocol's prices.
- **Health** = weighted collateral / weighted debt under the protocol's rule (1.00 = the threshold); Kamino and
  Jupiter Lend also give LTV against the liquidation LTV / threshold; marginfi gives maintenance assets / liabilities.
- **Liq. SOL price / Distance**: the SOL price at which the rule is met when SOL and its LSTs move together and
  everything else holds (`src/lending/exposure.ts`), and that move as a % of the protocol's own SOL price. Honest
  states instead of a number: *past the threshold now* (liquidated), *no SOL trigger* (SOL legs on both sides or debt
  covered by non-SOL collateral), *SOL does not move it* (no SOL leg), *JLP leg* (JLP's SOL share is not modelled),
  *unpriced* (a leg without an on-chain price here), *in liquidation* (Jupiter Lend tick already liquidated). Positions
  without a SOL distance carry their **health buffer** instead, never a SOL move (definition below).

### Health buffer (the same meaning on every protocol)

**buffer = 1 − weighted debt / weighted collateral**, both at the protocol's *liquidation* threshold and its own
prices (= 1 − 1/health): the fraction by which the weighted collateral value can fall, with the debt unchanged,
before the position becomes liquidatable. 0 % = at the threshold; 5 % = collateral can lose 5 % of its weighted value.

| Protocol | weighted debt | weighted collateral |
|---|---|---|
| Kamino | Σ borrow value × borrow factor (1 in an elevation group) | Σ deposit value × liquidation threshold (the group's in an elevation group) — Kamino's "unhealthy borrow value" |
| marginfi | L = Σ liabilities × (price + conf) × maintenance liability weight | A = Σ assets × (price − conf) × maintenance asset weight (e-mode boost, isolated = 0) |
| Jupiter Lend | the tick debt (supply × ratio(tick), before dust) × debt price | collateral value × the vault's liquidation threshold |

- **Price age**: the oldest price a position uses (Kamino Scope / cached reserve price, each marginfi bank's Pyth or
  Scope oracle, the Kamino prices of a Jupiter Lend vault) is part of the result. In the Krok Labs app a position is
  never Safe past **5 min** (Unknown; Watch / Danger / Liquidated stay) and is Unknown past 30 min. (marginfi's Pyth
  push feeds were measured up to ~5 min between updates, p90 ~4 min, so a tighter bound would flag normal positions.)
- **Unknown, never Safe**: an unpriced leg, or lending reads failing (old numbers kept, risk Unknown).
- Jupiter Lend positions are priced with Kamino oracle prices, not Jupiter Lend's own (±0.3 %).
- A protocol that cannot be read for a wallet is reported as failed for that wallet, never as "no borrow positions".

## Reuse decision (2026-12-08)

Acceptance case: one watched wallet's Kamino, marginfi and Jupiter Lend positions, refreshed every 20 s in a browser
through a read-only RPC proxy or the user's own RPC, no wallet address sent to a new third party, numbers matching the
protocol's own within a stated tolerance.

| Option (inspected 2026-12-08) | Covers | Gaps for the acceptance case |
|---|---|---|
| `@kamino-finance/klend-sdk` 14.0.1 (MIT, 14.1 MB unpacked; @solana/kit 8.3, anchor 0.28, scope / farms / kliquidity SDKs, axios, decimal.js) | obligations by owner (gPA), refreshed stats | bundle weight and a second Solana stack (kit) next to web3.js 1.x; its RPC calls are not the proxy's allow-listed shapes; adds nothing our parity-checked decoder lacks except Scope pricing, added here in ~30 lines |
| Kamino API `api.kamino.finance /kamino-market/<m>/users/<owner>/obligations` | refreshed stats per obligation | sends each watched address to Kamino; used only as the parity reference |
| `@mrgnlabs/marginfi-client-v2` 6.4.2 (MIT, 6.1 MB; anchor 0.30, switchboard on-demand, pyth receiver) and its successor `@0dotxyz/p0-ts-sdk` 2.12.0 (27.8 MB) | accounts by authority, health | same bundle / proxy issues; our decoder already matches the program's own `pulse_health` |
| `@jup-ag/lend` 1.0.0 (MIT, 2.2 MB; anchor, spl-token, axios) | PDA seeds (vault config / state / metadata, position, tick), tick math, oracle price via a **simulated** view call | no per-user position discovery (only Jupiter's HTTP API); the oracle view needs `simulateTransaction` of a transaction the proxy does not relay |

**Decision: our decoders**, plus three additions: per-wallet discovery, Scope pricing of Kamino reserves, and Jupiter
Lend PDAs with the SDK's seeds (`src/lending/wallet.ts`, seeds read from `@jup-ag/lend` 1.0.0
`dist/shared/lend.cGbsjMF-.mjs`). No package added, no address to a new third party. The SDKs and APIs are used only as
parity references.

## RPC budget

Discovery (per wallet; the app repeats it every 5 min, or on Retry):

| Protocol | Calls |
|---|---|
| Kamino | 1 × `getProgramAccounts` klend, `dataSize` = Obligation, owner `memcmp` @64, keys only |
| marginfi | 1 × `getProgramAccounts`, `dataSize` = Account, group @8, authority @40, keys only |
| Jupiter Lend | 1 × `getTokenAccountsByOwner` (SPL Token, 72-byte slice); if it holds amount-1 tokens not seen before: 1 × `getMultipleAccounts` of those mints, then 1 × `getProgramAccounts` (Position discriminator, mint @14, keys only) per bare NFT mint (supply 1, 0 decimals, no authorities). A mint's answer is kept. More than 12 candidates: Jupiter Lend is reported as failed for that wallet. |

Measured on the public endpoint 2026-12-08: owner-filtered scans 70–170 ms; typical discovery 3–6 calls per wallet
(28 sampled wallets: 2–4 gPA + 1 token-accounts call, up to 10 gPA for a wallet holding several NFTs).

Refresh (the app: every 20 s, only while the tab is visible): **one `getMultipleAccounts` per 100 keys for ALL
wallets together** — their obligations / accounts / positions plus reserves, markets, the Scope price feeds (≤ 2
accounts of 28.7 KB), banks, bank oracle accounts, vault accounts and ticks. Keys needed last time are requested up
front, so a second round happens only when a position moved into a new reserve, bank or vault (cold start: 2–4
rounds). Plus, only when a Jupiter Lend position exists, the main-market reserve list once per 30 min
(`getProgramAccounts`, 58 × 32-byte slice).

The proxy rules in `src/rpc/lendingScans.ts` accept `getProgramAccounts` / `getTokenAccountsByOwner` **only** in these
exact shapes (program, filter list, one address-shaped value where a wallet or mint goes, base64, a slice of at most
72 bytes; tested), so a proxy built on them cannot be used to download program state or scan any other program.

## Parity (2026-12-08, public endpoint)

Wallets sampled at spaced ranks of each protocol's borrowers, read with this package's path (discover + readWallets),
against the protocol's numbers at the same moment. Rows numbered; no address kept. Pass bars were fixed before the run.
The parity script is part of the private app.

**Kamino** vs Kamino's API (refreshedStats), bar: |LTV diff| ≤ 0.002, |liq. LTV diff| ≤ 0.002, SOL liq. price within
0.2 % of the API-implied one. 12 obligations in two runs (debt < $1k to $10k–100k, 1–3 collateral and 1–3 debt
legs): **12 PASS**; LTV diff ≤ 0.0002, liq. LTV diff 0.0000, SOL liq. price diff ≤ 0.031 %. Before Scope pricing,
with each reserve's cached price, 1 of 8 failed (deposits +0.14 %, SOL liq. price −0.47 % with a 6.6-min-old reserve
price): that is why the per-wallet path prices with Scope.

**Kamino, other markets** (2026-12-08): the 3 largest non-main markets by obligations with debt (~1,500 each),
4 positions per market, same bar on LTV and liquidation LTV (none of the sampled positions had a SOL trigger: JLP legs
and non-SOL pairs, debt < $1k to $10k–100k): **12 PASS**; deposits, debt, LTV and liquidation LTV all equal to
Kamino's API (diff 0.0000). The app still labels these markets "not parity-checked".

**marginfi** vs the program (simulated `lending_account_pulse_health`, nothing signed or sent), bar: A and L
within 0.3 %. 12 accounts (Pyth push, PythLST, PythMSOL, Fixed; SOL-down / SOL-up / hedged / no SOL leg): **12 PASS**;
A within 0.051 %, L within 0.038 %, health ratio identical to 3 decimals in 11 of 12 (1.0812 vs 1.0808 in one).

**Jupiter Lend** vs Jupiter Lend's public API amounts and its oracle, bar: liquidation collateral price (debt per
collateral) within 0.3 % of the API amounts, SOL liq. price within 0.5 % of the one implied by Jupiter Lend's
oracle. 12 positions (SOL/USDC, SOL/USDT, SOL/USDG, SOL/EURC, JupSOL/SOL, JLP/USDC, JLP/USDG): **12 PASS**; liq.
collateral price within 0.053 %, debt within 0.059 %, SOL liq. price within 0.071 % of Jupiter Lend's own oracle
(our Kamino Scope price vs JL oracle: ≤ 0.071 % on SOL vaults, 0.13 % on JLP vaults, which are not placed on the
SOL axis anyway). Only these differences are published.

`test/lendingWallet.test.ts` replays the recorded lending fixtures through the per-wallet path with synthetic owners:
the same liquidation prices and debts as the market-wide decoders, the recorded protocol ratios, discovery by owner
only, one `getMultipleAccounts` on a warm refresh, Unknown on stale or unpriced, failures per protocol.

## Not verified / limits

- Sample sizes are small and mostly small borrowers (largest checked: Kamino $10k–100k, Jupiter Lend $1k–10k);
  large borrowers were checked for the shared decoders in [lending-levels.md](lending-levels.md), not through this path.
- Kamino markets other than the main market: 12 positions in the 3 largest passed (above), but no SOL-triggered one
  was in that sample and the smaller markets were not checked.
- An RPC provider may refuse `getProgramAccounts` on klend / marginfi even with filters; then discovery fails per
  protocol (reported as such).
- Not modelled: Kamino obligation orders / autodeleverage, marginfi Kamino-wrapped banks' same-slot refresh, Jupiter
  Lend branches of liquidated ticks, LST depegs, JLP's SOL share; Jupiter Lend uses Kamino prices, not its oracle.

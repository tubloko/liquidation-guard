# Lending liquidation levels (SOL)

The `/map/SOL` page can draw, next to the Jupiter Perps map, the borrower debt of **Kamino (main market)**,
**marginfi (main group)** and **Jupiter Lend** that becomes liquidatable at each SOL price, in the same ~0.25% price
buckets. Toggle: Perps (default) / Lending / Both. The default Perps view shows the perps map only (plus the toggle);
the lending tiles, the lending age and the method notes appear in the Lending and Both views. Only sums per bucket are
published: no wallet, obligation, account or position address.

## What a level is

Each protocol's own liquidation rule, re-expressed from internal decoders and checked against the protocol:

| Protocol | Rule (liquidatable when) | Prices |
|---|---|---|
| Kamino | borrow-factor-adjusted debt ≥ Σ deposit value × liquidation threshold; in an elevation group the group's threshold and borrow factor 1 | each reserve's last refreshed price (`Reserve.liquidity.market_price_sf`) |
| marginfi | Σ liabilities × (price + conf) × maintenance liability weight ≥ Σ assets × (price − conf) × maintenance asset weight (e-mode boosts applied, Isolated assets count 0) | the bank's own oracle: Pyth push (conf × 2.12, ≤ 5%), Scope, Fixed, and × stake-pool / Marinade / single-validator-pool / Kamino / Jupiter Lend exchange rates |
| Jupiter Lend | the position's tick ratio > debt-per-collateral × liquidation threshold (`ratio(tick)/2^48 > dpc × LT`, vault exchange prices applied) | on-chain USD prices of the two mints (Kamino reserves, then marginfi oracles), not Jupiter Lend's own oracle |

A SOL move by a factor *k* scales every leg in SOL or a SOL liquid-staking token (`packages/core/src/lending/groups.ts`; marginfi's
LST / mSOL / staked-SOL banks by their setup) and holds everything else. With weighted sums `collSol`, `collOther`,
`debtSol`, `debtOther` (`packages/core/src/lending/exposure.ts`):

- `(collSol − debtSol)·k + (collOther − debtOther) = 0` gives *k\**; liquidation price = protocol SOL price × *k\**;
- net SOL collateral → liquidated if SOL **falls** to it (bars left of the mark); net SOL debt → if SOL **rises**;
- already past the threshold → "past threshold now" (counted, not drawn); hedged (LST/SOL loops) or covered by non-SOL
  collateral → "no SOL trigger" (counted, not drawn); no SOL leg at all → not part of the SOL map; debt < $1 → skipped;
- a leg in **JLP** (Jupiter's perps liquidity token: a basket holding SOL next to BTC, ETH and stables, so its price only
  partly follows SOL) → "JLP leg" (counted with its debt, not drawn), in either direction (JLP/SOL, JLP/USDC, SOL/JLP).
  Holding JLP at its price would draw a JLP-collateral / SOL-debt position as a "SOL rises" bar, and moving it fully
  with SOL would be just as wrong; splitting JLP by its pool's SOL share is not implemented (`packages/core/src/lending/groups.ts`
  `PARTLY_SOL`).

The bar size is the borrower's whole debt at snapshot prices. A level is a price, so it does not go stale when the mark
moves; it changes when borrowers act and as interest accrues. A "SOL falls" level above the live mark (or a "SOL rises"
level below it) has already been passed since the snapshot: the chart fades it and no "liquidated by a x% move" number
counts it; the link card leaves it out.

## Collector, cadence and RPC budget

`scripts/lending-snapshot.ts` (`npm run lending-snapshot -- --out <dir> [--survey] [--if-older-than <minutes>]`) writes
`lending-SOL.json` next to the map files; schema `lib/data/lendingSchema.ts` (`schema: 1`, `kind: "lending"`, the perps
bucket tuple with long = "SOL falls" and short = "SOL rises", plus one part per protocol with its own timestamp and, when
it was kept from an earlier run, an error code: `timeout`, `refused`, `http_429` or `other`).

Cadence: `.github/workflows/snapshot.yml` (the perps map workflow, and the **only writer** of the `data` branch) runs the
collector as one fail-soft step of every run with `--if-older-than 170`, so the file is refreshed about every 3 hours by
whichever runs GitHub starts (its schedule or its self-chaining fallback); the lending RPC secret is scoped to that step.
`.github/workflows/lending.yml` has no schedule: run by hand, it asks `snapshot.yml` for one run with `lending: force`.

Robustness: every reader (page, link card, the collector reading its previous file) deep-checks the file
(`parseLendingMap`): each part, its totals and every bucket must be finite, non-negative and on the grid; a part that
fails is dropped and the combined buckets are rebuilt from the rest. A protocol that fails keeps its previous part only
if that part is ≤ 24 h old and passes the same check; a fresh part that fails it is never written. A protocol whose SOL
reference price is older than 30 minutes (Kamino's SOL reserve refresh, marginfi's Pyth publish time) counts as failed.
The page shows the lending age separately, warns after 4 h and stops using the file after 24 h; any lending element that
still throws while rendering is caught by an error boundary and the page falls back to the perps map alone.

Measured 2026-12-04 on the public endpoint (`api.mainnet-beta.solana.com`, `base64+zstd`, one run ≈ 18–22 s):

| Protocol | Calls per run | Accounts read | Borrowers drawn / not drawn |
|---|---|---|---|
| Kamino main market | 3: gPA reserves (58), gMA market, **one** gPA of every obligation with debt (`has_debt` memcmp, 2,190-byte slice, ~26 MB) | 50,407 obligations with debt | 13,214 drawn; 11,531 no SOL trigger; 58 with a JLP leg; 25,604 no SOL leg or < $1 |
| marginfi main group | 4: gPA banks (166), **one** gPA of all accounts (1,664-byte slice, ~64 MB), 2 × gMA oracle accounts (141 keys) | 165,410 accounts, 73,271 with liabilities | 8,014 drawn; 15,870 no SOL trigger; 302 with a JLP leg; 12 past threshold; 7 unpriced (PT tokens) |
| Jupiter Lend | 5: gPA vault configs / states / metadata (112 vaults), gPA positions (63-byte slice, ~21 MB), gPA ticks (19-byte slice, ~20 MB) | 67,358 positions (53,919 supply-only), 80,060 ticks | 3,824 drawn; 1,624 no SOL trigger; 2,036 with a JLP leg (mostly JLP/USDC loops); 2,625 in liquidated ticks and 118 without an on-chain price (not drawn) |
| **Total** | **12 calls** (≈ 9 gPA + 3 gMA) | | |

At 8 runs a day that is ~96 calls/day. The public endpoint answered every call in one piece; `LENDING_RPC_URL` (optional,
an RPC key used for nothing else) is used only for a call the public endpoint refuses. Note: Helius refuses plain gPA on
large sets (it offers a paged `getProgramAccountsV2` instead), so a Helius key there would not rescue the two big scans;
an endpoint that serves full gPA (or a paged fallback) is needed if the public endpoint starts refusing them.

## Parity (2026-12-04, `scripts/lending-parity.ts`)

For the 10 largest SOL-exposed borrowers of each protocol plus three mid-size ones (ranks ~100–3,000), our decoder versus
the protocol's own numbers read at the same moment: 39 borrowers, **38 with a reference** (M8 below has none). Rows are
numbered, not addressed; debt is shown as a size band and only the differences are published (no liquidation prices or
balances of individual borrowers).

**Kamino** vs `api.kamino.finance /kamino-market/<market>/users/<owner>/obligations` (refreshedStats). "API-implied" =
the liquidation price from Kamino's refreshed totals (borrowLiquidationLimit, borrow-factor-adjusted debt) split into
legs in our proportions. The 0.04% rows are Kamino's API pricing at a slightly newer oracle price than the reserve's
cached one (at the same SOL price the two agree exactly). Deposits agree within display rounding (≤ 0.2%) in every row.

| # | Side | Debt (size band) | LTV diff | Liq. LTV diff | SOL liq. price diff (ours vs API-implied) |
|---|---|---|---|---|---|
| K1 | down | ≥ $10M | 0.00% | 0.00% | 0.00% |
| K2 | down | ≥ $10M | 0.00% | 0.00% | 0.00% |
| K3 | down | ≥ $10M | 0.05% | 0.00% | 0.04% |
| K4 | down | $1M–10M | 0.00% | 0.00% | 0.01% |
| K5 | down | $1M–10M | 0.04% | 0.00% | 0.04% |
| K6 | down | $1M–10M | 0.03% | 0.00% | 0.04% |
| K7 | down | $1M–10M | 0.04% | 0.00% | 0.04% |
| K8 | down | $1M–10M | 0.00% | 0.00% | 0.00% |
| K9 | down | $1M–10M | 0.00% | 0.00% | 0.00% |
| K10 | down | $1M–10M | 0.05% | 0.00% | 0.04% |
| K11 | down | $10k–100k | 0.05% | 0.00% | 0.04% |
| K12 | down | $1k–10k | 0.06% | 0.00% | 0.04% |
| K13 | down | $1k–10k | 0.05% | 0.00% | 0.04% |

**marginfi** vs the program itself: a simulated `lending_account_pulse_health` (permissionless, `sigVerify` off, nothing
signed or sent) writes the maintenance asset / liability values at current prices into the account's health cache,
read back from the simulation. Differences are oracle updates between our read and the simulation's slot. M8 uses a
Jupiter-Lend-wrapped bank: the program returned no value in simulation (a same-slot refresh is needed), so it has no
reference. Separately, the 10 largest accounts our model calls "past threshold now" were all confirmed unhealthy by the
program (before e-mode was modelled, the program called all 10 healthy: e-mode is required).

| # | Side | Debt (size band) | Oracle setups | Maint. assets A diff | Maint. liabilities L diff | SOL liq. price diff (ours vs program-implied) |
|---|---|---|---|---|---|---|
| M1 | down | $1M–10M | PythPushOracle+PythLST+Scope+PythMSOL | 0.05% | 0.00% | -0.06% |
| M2 | down | $100k–1M | PythPushOracle | 0.05% | 0.00% | -0.05% |
| M3 | down | $100k–1M | PythPushOracle | 0.05% | -0.01% | -0.06% |
| M4 | down | $100k–1M | PythPushOracle | 0.05% | 0.00% | -0.05% |
| M5 | down | $100k–1M | PythPushOracle+PythMSOL | 0.05% | -0.01% | -0.06% |
| M6 | up | $100k–1M | PythPushOracle | 0.01% | -0.02% | 0.03% |
| M7 | down | $100k–1M | PythLST+PythPushOracle | 0.01% | 0.00% | -0.01% |
| M8 | down | $100k–1M | PythPushOracle+PythLST+JuplendPythPull+PythMSOL | n/a | n/a | n/a |
| M9 | up | $10k–100k | PythPushOracle+Scope+PythLST | 0.00% | -0.10% | 0.19% |
| M10 | down | $10k–100k | PythPushOracle | -0.01% | 0.00% | 0.02% |
| M11 | down | $1k–10k | Scope+PythPushOracle+PythLST | -0.03% | 0.00% | 0.03% |
| M12 | down | < $1k | PythPushOracle | -0.02% | 0.00% | 0.02% |
| M13 | down | < $1k | PythPushOracle | -0.09% | 0.00% | 0.09% |

**Jupiter Lend** vs `lite-api.jup.ag /lend/v1/borrow/positions` and `/borrow/vaults` (validation only, run by hand;
nothing from these APIs is served by the site; the test fixtures keep two rounded ratios per position, see below).
"Liq. collateral price" is debt tokens per collateral token at which the position is liquidated: ours from the tick and
the vault's stored exchange prices, the API's from its own amounts (borrow + dust over supply, over LT). Debts agree
within display rounding (≤ 0.2%) in every row. The −0.09% rows are LST vaults whose stored exchange prices lag interest accrued
since the vault's last update (the API and the program accrue to now): our level is ~0.1% optimistic there, under half a
bucket. The last columns convert to a SOL price with Jupiter Lend's own oracle instead of our on-chain prices: the gap is
the price-source difference at that moment (0.15% here). J5 has a JLP leg: the decoder matches, but since then such
positions are counted apart and not drawn (see "What a level is").

| # | Vault pair | Side | Debt (size band) | Liq. collateral price diff (ours vs API amounts) | SOL liq. price diff (ours vs with JL oracle) | Our price vs JL oracle |
|---|---|---|---|---|---|---|
| J1 | JupSOL/USDC | down | ≥ $10M | -0.09% | -0.24% | 0.15% |
| J2 | JupSOL/USDC | down | ≥ $10M | -0.09% | -0.24% | 0.15% |
| J3 | SOL/USDC | down | $1M–10M | 0.00% | -0.15% | 0.15% |
| J4 | dfdvSOL/USDC | down | $1M–10M | -0.09% | -0.24% | 0.15% |
| J5 | JLP/SOL | up | $1M–10M | 0.00% | -0.08% | -0.08% |
| J6 | SOL/USDC | down | $1M–10M | 0.00% | -0.15% | 0.15% |
| J7 | SOL/USDC | down | $1M–10M | 0.00% | -0.15% | 0.15% |
| J8 | SOL/USDC | down | $1M–10M | 0.00% | -0.15% | 0.15% |
| J9 | SOL/USDC | down | $1M–10M | 0.00% | -0.15% | 0.15% |
| J10 | SOL/USDC | down | $1M–10M | 0.00% | -0.15% | 0.15% |
| J11 | JupSOL/USDC | down | $10k–100k | -0.09% | -0.24% | 0.15% |
| J12 | JitoSOL/USDC | down | $1k–10k | -0.09% | -0.24% | 0.15% |
| J13 | SOL/USDT | down | $1k–10k | -0.03% | -0.31% | 0.28% |

`test/lending.test.ts` replays recorded bytes of 3–4 borrowers per protocol against the protocol numbers recorded with
them. The fixtures (`scripts/record-lending-fixtures.ts`, scrubbing in `lib/lending/fixtureScrub.ts`, checked by the
tests) are de-identified: the borrowers are **mid-ranked** (the median, by debt, of each kind of case), each borrower slice
is rebuilt from the fields the decoders read with every other byte zero (no owner, authority or position mint, no
Jupiter Lend vault id / position number, no market values or timestamps), all balances are multiplied by one random
factor per recording that is not stored (liquidation prices and ratios do not change with it), and the protocol
references are kept as rounded ratios only: Kamino LTV and liquidation LTV and marginfi A/L to 3 decimals, Jupiter Lend
debt per collateral to 4 significant digits. No absolute API value and no recording time is stored. Protocol-level
accounts (reserves, banks, oracle and vault accounts) are kept as read: they are public state, and their own update
times still date the recording roughly.

## Known limits

- SOL only. LST depegs, oracle-specific deviations (e.g. Jupiter Lend's own oracle vs our prices, ±0.3%), Kamino
  autodeleverage / obligation orders and marginfi Kamino-wrapped banks' same-slot refresh are not modelled.
- JLP legs (any protocol) are counted, not drawn: JLP's SOL share is not modelled.
- Jupiter Lend: positions in liquidated ticks (~2.6k, mostly dust) and vaults whose mints have no on-chain price here
  (USDGO, rkuSOL, japanSOL and some single-validator tokens: ~70–120 positions) are not drawn; vault types 2/3 (not in
  Jupiter's vault list) are skipped.
- marginfi: PT-token banks (Exponent) are unpriced (7 accounts).

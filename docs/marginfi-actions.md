# marginfi: repay or add collateral

For a marginfi account of the **main group** the cockpit offers the same two transactions as for a Kamino obligation
(`docs/kamino-actions.md`), signed in the owner's own wallet: **repay part of a debt** (or all of it) and **add
collateral** (deposit more of a token the account already holds), from the wallet's balance. Code: `lib/marginfi/*`
(accounts, build, structural, guard, read, flow), the shared sheet `components/collateral/LendingActionSheet.tsx` with
the marginfi adapter `components/collateral/MarginfiActionSheet.tsx` (loaded only when opened), the `/api/rpc`
allow-list in `packages/core/src/rpc/proxy.ts`. Checks: `test/marginfiActions.test.ts`, `scripts/marginfi-actions-sim.ts`.

**Status:** every check below passed; **no transaction from this app has been sent yet**. The first real send is a
manual test by the owner.

## Reuse decision (2026-12-09)

Acceptance case: one main-group marginfi account, repay or deposit from the connected wallet, built in the browser
with `@solana/web3.js` 1.99, simulated through `/api/rpc` (allow-listed shapes only) or the user's own RPC, guarded
account by account, and the simulated result equal to our predicted buffer.

| Option (inspected 2026-12-09) | Covers | Gaps for the acceptance case |
|---|---|---|
| `@mrgnlabs/marginfi-client-v2` **6.4.2** (npm, published 2026-06-03; package.json `MIT`, the tarball's LICENSE file is Apache-2.0; maintainers mrgn; no install script) | `MarginfiAccountWrapper.makeRepayIx / makeDepositIx`, health simulation | the old line: IDL 0.1.7 (the program is at 0.1.12, see below); anchor 0.30, Switchboard on-demand 2.14, Pyth receiver, spl-token 0.1.8; 6.1 MB unpacked. Superseded by the p0 SDK below. |
| `@0dotxyz/p0-ts-sdk` **2.12.0** (npm, published 2026-11-03, repo `0dotxyz/p0-ts-sdk`, MIT, LICENSE file MIT; maintainers include the mrgn team; no install script; marginfi IDL **0.1.12** inside) | `makeRepayTx` / `makeDepositTx` (wrap SOL, order closes, "premium refresh" = pulse_health when a liability bank has premium on), `simulateAccountHealthCacheWithFallback`; a light `./instructions` entry (13.7 kB, bn.js + web3.js) with the raw `makeRepayIx` / `makeDepositIx` | main entry 2.3 MB of JS, 27.8 MB unpacked, imports anchor 0.30, `ws`, msgpack, borsh, decimal.js, bignumber.js; its account / bank loading (`fetchMultipleBanks`, oracle and integration metadata, partly from marginfi's HTTP API) uses calls `/api/rpc` does not forward. The `./instructions` entry would replace ~40 lines (two 7-account instructions) and still leaves the dependency-free structural check, the guard and the reads to us. |
| Own builder from the IDL 0.1.12 | exactly the instructions marginfi's app sends (below) | we maintain ~900 lines (accounts, build, structural, guard, read, flow); IDL changes must be followed (the simulation catches drift) |

**Decision: own builder.** The action is one instruction of 7 accounts and 17–18 bytes of data; the structural check
that `/api/rpc` runs on the Edge must parse that exact layout without dependencies anyway, so a package would add a
second encoder, not remove ours. Interface facts only: the marginfi IDL 0.1.12 (`src/idl/marginfi_0.1.12.json` as
bundled in p0-ts-sdk 2.12.0, MIT), the marginfi-v2 program source (**Apache-2.0**, `mrgnlabs/marginfi-v2` main @
`eaec844`, 2026-12-01: `instructions/marginfi_account/{repay,deposit,pulse_health}.rs`, `state/marginfi_account.rs`,
`utils/general.rs`, `type-crate/src/{constants,types/*}.rs` read for semantics), the p0 SDK's `makeRepayIx3`,
`makeDepositIx3`, `computeBankRiskAccountKeys`, `composeRemainingAccounts` (MIT, read only, re-expressed for the
simulation script's health accounts), and marginfi's own mainnet transactions. No code was copied; no package was
added or executed (the tarballs were unpacked and read only); CSP unchanged, no new external host.

What the program source says (and the simulations confirm):

- `lending_account_repay(amount, repay_all: Option<bool>)`: no price, oracle or health accounts. `repay_all = true`
  computes the whole liability (plus any premium already owed) at that slot, rounds it **up** to a base unit (the
  fraction goes to the insurance fund) and closes the balance; `amount` is then ignored. A partial repay larger than
  the debt fails (`OperationRepayOnly`) and one that would leave less than one liability share fails
  (`IllegalBalanceState`): the app turns any amount within one share of the debt into "repay all".
- `lending_account_deposit(amount, deposit_up_to_limit: Option<bool>)`: no price or health accounts; refused when the
  bank is paused or reduce-only, over its deposit limit, or for an asset tag that does not match the account.
- Both accept only standard banks (asset tag DEFAULT / SOL / STAKED); Kamino, Drift, Solend and Jupiter Lend
  "integration" banks need their own instructions. Token-2022 mints are passed as the first remaining account; a
  transfer fee makes the program pull more than `amount`.
- `lending_account_pulse_health` (permissionless) writes the account's health cache; it records stale-oracle and
  engine errors in the cache instead of failing.

## The reference: what marginfi's own app sends

Observed on mainnet on 2026-12-09 (`getSignaturesForAddress` on the marginfi program + `getTransaction`, plain repay
and deposit transactions; flash-loan / leverage / integration-bank transactions left out; 6 deposits, 4 repays):

- **Deposit**: SetComputeUnitLimit, SetComputeUnitPrice, `lending_account_deposit` with 7 accounts (group, account
  (w), authority (w, s), bank (w), the authority's token account (w), the bank's liquidity vault (w), token program),
  data = amount + `None`. 44,873–57,510 CU.
- **Repay**: the same 7 accounts, data = amount + `Some(false)`. For SOL: CreateIdempotent (own wSOL account), System
  transfer, SyncNative before the repay (no unwrap after). 49,526–51,572 CU.
- Version-0 transactions with two address lookup tables; no pulse_health, no oracle accounts, no order closes. Some
  carry two instructions of another program (`L2TE…`) after the action, most likely assertions a wallet adds
  (Lighthouse); they are not marginfi's.

The liquidity vault is the PDA `["liquidity_vault", bank]` of the marginfi program for every recorded bank (test).

## The transaction this app builds

```
SetComputeUnitLimit (100,000; SOL 130,000; cap 200,000)   SetComputeUnitPrice (50,000 µlamports)
[SOL: CreateIdempotent(owner wSOL) · Transfer(owner → own wSOL) · SyncNative]
lending_account_repay(amount, Some(repay_all))  |  lending_account_deposit(amount, None)      [+ mint: Token-2022]
[SOL: CloseAccount(own wSOL → owner)]
```

No lookup tables (the largest transaction is 575 B). The simulation is asked for the marginfi account after the
action (`accounts: [account]`): the sheet values **the balances the program wrote** with the Borrow positions rule and
shows that buffer next to the one we predicted from the amount. A trailing `pulse_health` (the program's own health)
was considered and left out: marginfi's app does not send it for plain actions, it would sign extra instructions,
and with an oracle older than the bank's maximum age it records an error instead of a value. The simulation script
adds it (simulation only) to compare our rule with the program's.

- **Repay all**: `repay_all = Some(true)`; the program takes exactly what is owed (rounded up to one base unit) and
  closes the balance. Offered when the wallet holds the debt + 0.1 %; `amount` carries that most-it-may-take value
  (the program ignores it); for SOL that much is wrapped and the rest returns at CloseAccount. A typed amount within
  one liability share of the debt becomes "repay all".
- **Structural check** (`packages/core/src/marginfi/structural.ts`, also run by `/api/rpc` for any transaction that calls marginfi):
  programs Compute Budget / System (Transfer only) / Token (SyncNative, CloseAccount only) / Associated Token
  (CreateIdempotent only) / marginfi (`lending_account_repay` with an explicit repay-all flag, or
  `lending_account_deposit` with `deposit_up_to_limit = None`; exactly one); the sequence above; **main group only**;
  one signer = fee payer = the instruction's authority; 7 accounts (+ the read-only mint for Token-2022); group, token
  program and mint read-only; **writable accounts = fee payer, marginfi account, bank, source token account, liquidity
  vault, nothing else**; wrap / close only on the owner's own source account; no lookup tables; CU limit ≤ 200,000,
  price ≤ 2,000,000 µlamports.
- **Guard** (`packages/core/src/marginfi/guard.ts`): against the freshly read account and bank: authority = connected wallet =
  fee payer, account, bank, liquidity vault = the bank's stored vault = its PDA, source = the owner's ATA re-derived
  for the mint's owner program, token program = the mint's owner, Token-2022 mint, amount and repay-all flag exactly
  as entered, a debt (repay) or collateral (deposit) balance in that bank, SOL wrap exactly as entered. After signing,
  the signed message must be byte-identical and passes the guard again (`verifySignedBytes`, shared with the other
  actions).
- **Refused, with a message**: accounts of other groups; a locked account (disabled, frozen, in a flash loan,
  receivership, deleverage, order execution, rebalance); collateral in an integration bank (Kamino / Drift / Solend /
  Jupiter Lend); a Token-2022 token with a transfer fee; deposits into a bank that is not operational; repays into a
  paused bank; not enough balance; not enough SOL for fees.

## Advice and preview (our math)

The leg model of `packages/core/src/kamino/math.ts` with marginfi's rule (`packages/core/src/marginfi/read.ts`, the same as the Borrow positions
row): A = Σ assets × (price − conf) × maintenance asset weight (e-mode boost, isolated = 0), L = Σ liabilities ×
(price + conf) × maintenance liability weight, buffer = 1 − L / A, each bank's own oracle. The confidence is folded
into each leg's weight, so the repay / deposit-for-target formulas are Kamino's. A full repay recomputes e-mode on the
remaining liabilities (the program does the same). Fees: network fee ≤ 5,000 + limit × price lamports (≈ 0.00001
SOL); marginfi charges no fee on a repay or a deposit (the repaid amount includes the interest accrued so far).

## Simulation against real accounts (2026-12-09)

`npx tsx scripts/marginfi-actions-sim.ts` (read-only): main-group accounts from recent marginfi transactions (program
signatures, and with `--from` the SOL bank and the USDC bank); the authority as fee payer, `sigVerify: false`,
`replaceRecentBlockhash: true`; amounts the authority's wallet actually holds (30 % of a debt, all of it when the wallet
covers debt + 0.1 %, 20 % of a wallet balance for a deposit). Account = first 6 hex of sha256(address). Three
columns per row: our prediction from the amount; our rule applied to **the balances the program wrote** in the
simulation of the exact transaction the app would ask to sign ("from the simulated balances", what the sheet shows);
and the program's own maintenance health from the same transaction **plus** a trailing `lending_account_pulse_health`
(simulation only). "Before" program = a pulse-only simulation. Rows from three runs on 2026-12-09 (~20:00–20:40 UTC);
an account seen in several runs is shown once.

| account / action | amount | buffer before: ours / program | predicted (ours) | from the simulated balances | ours − sim | program pulse_health after (simulation only) | ours − program | simulation of the transaction to sign |
|---|---|---|---|---|---|---|---|---|
| 203176 repay SOL | 0.034681 | 75.238% / 75.238% | 78.141% | 78.141% | 0.0 bp | 78.141% | 0.0 bp | OK 73988 / 130000 CU, 575 B |
| 860898 repay USDC | 14.977 | 50.545% / 50.545% | 62.929% | 62.929% | 0.0 bp | 62.929% | 0.0 bp | OK 46132 / 100000 CU, 440 B |
| 860898 deposit A7bd… | 0.024764 | 50.545% / 50.545% | 53.878% | 53.878% | 0.0 bp | 53.878% | -0.0 bp | OK 44315 / 100000 CU, 439 B |
| 0197cd repay USDT | 19.983 | 23.162% / — | 26.777% | 26.777% | 0.0 bp | n/a (6504) | — | OK 46235 / 100000 CU, 440 B |
| 0197cd deposit SOL | 0.0010552 | 23.162% / — | 23.170% | 23.170% | 0.0 bp | n/a (6504) | — | OK 48739 / 130000 CU, 574 B |
| 0197cd deposit SOL | — | skipped: asset tag 6 (integration bank) |
| 72d0e0 repay SOL | ALL 0.016613 | 18.854% / 18.854% | debt cleared | debt cleared | — | no debt | — | OK 47729 / 130000 CU, 575 B balance closed |
| 72d0e0 deposit jSOL | 0.041390 | 18.854% / 18.854% | 77.172% | 77.172% | 0.0 bp | 77.167% | 0.5 bp | OK 44077 / 100000 CU, 439 B |
| 13e028 deposit SOL | 0.0088655 | 16.272% / 16.272% | 16.280% | 16.280% | 0.0 bp | 16.280% | -0.0 bp | OK 48773 / 130000 CU, 574 B |
| 90a246 repay SOL | 0.026581 | 80.430% / 80.430% | 81.158% | 81.158% | 0.0 bp | 81.158% | 0.0 bp | OK 57500 / 130000 CU, 575 B |
| 9a50d1 repay USDC | 0.030549 | 38.686% / — | 38.686% | 38.686% | 0.0 bp | n/a (6504) | — | OK 46031 / 100000 CU, 440 B |
| 9a50d1 deposit WBTC | 4.9000e-7 | 38.686% / — | 38.686% | 38.686% | 0.0 bp | n/a (6504) | — | OK 44169 / 100000 CU, 439 B |
| 9a50d1 deposit SOL | — | skipped: asset tag 6 (integration bank) |
| c24220 deposit JupSOL | 7.9245 | 26.473% / 26.473% | 26.496% | 26.496% | 0.0 bp | 26.496% | -0.0 bp | OK 44428 / 100000 CU, 439 B |
| c24220 deposit mSOL | 0.00010680 | 26.473% / 26.473% | 26.473% | 26.473% | 0.0 bp | 26.478% | -0.5 bp | OK 44867 / 100000 CU, 439 B |
| fda1fe repay SOL | 0.36724 | 24.503% / 24.503% | 25.270% | 25.270% | 0.0 bp | — | — | OK 59181 / 130000 CU, 575 B |
| fda1fe deposit A7bd… | 0.000090340 | 24.503% / 24.503% | 24.503% | 24.503% | 0.0 bp | 24.522% | -1.8 bp | OK 44618 / 100000 CU, 439 B |
| 36d904 repay SOL | 0.22762 | 47.042% / 47.042% | 62.930% | 62.930% | 0.0 bp | 62.930% | 0.0 bp | OK 57463 / 130000 CU, 575 B |
| fa1723 deposit USDT | 5.6375 | 51.865% / 51.866% | 51.954% | 51.954% | 0.0 bp | 51.955% | -0.1 bp | OK 46526 / 100000 CU, 439 B |

Summary (the three runs together):

- **31 of 31 simulations of the transaction to sign succeeded** on 11 accounts: partial repays (USDC, USDT, SOL),
  **repay all** of a SOL debt (`repay_all`; the balance is closed in the simulated account), **SOL debt** (wSOL wrap
  / close), deposits of SOL, LSTs (jSOL, JupSOL, mSOL, an LST bank), USDT, WBTC. 44,077–73,988 CU (≤ 57 % of the
  limit set), 439–575 B. Two deposits were skipped by design: SOL collateral held in a Jupiter Lend bank (asset tag 6).
- **Predicted vs the simulated balances: 31 of 31 within 0.05 bp** (printed 0.0 bp): the instruction does exactly
  what the amount says, in shares.
- **Predicted vs the program's pulse_health: 19 comparisons, 15 within 0.1 bp, the others 0.5, 0.5, 1.3 and 1.8 bp**
  (the same accounts matched at ≤ 0.1 bp in another run: prices moving between our read and the simulation slot).
  No program value for accounts holding a Jupiter Lend bank (`JuplendLendingStale`, 6504: needs a same-slot rate
  update) or where the pulse variant exceeded 1,232 B.
- In an earlier exploratory run the SOL Pyth feeds were older than the banks' maximum age: pulse_health recorded
  `PythPushStalePrice` (6050) instead of a value while the repay / deposit itself simulated OK. That is why the app
  does not rely on (or sign) pulse_health.
- One bank seen had premium on; no balance carried premium outstanding.
- Stop rule (two failed attempts → stop): not triggered. The first pulse-bearing build ran out of compute and its
  structural check rejected the bank's writable flag inside pulse_health; both were fixed, then pulse_health was
  removed from the signed transaction (above). The action itself simulated and matched on the first attempt.
- Browser path on `next start` (local, public RPC through `/api/rpc`), a watched (not connected) wallet: Closest card
  → Preview → "Max (wallet)" → Check & simulate → "Simulated OK", buffer after 63.01 % (simulated balances) · ours
  63.01 %, `lending_account_repay`, 46,134 CU, no sign button. The Kamino sheet on the shared shell, same check:
  deposit simulated OK, 61.05 % (Kamino, simulated) · ours 61.05 %.

## Not verified / not supported

- **No real send.** Signing, broadcast and the confirmed state are unit-tested only; the first real repay is the owner's
  manual test (small amount, his own account).
- Token-2022 banks: built and unit-tested (mint as remaining account), none was in the simulated sample.
- Premium ("premium_outstanding" on a liability): read and added to the debt for "repay all"; no premium-active bank
  appeared in the samples, so a partial repay on such a bank (premium is settled first) is not checked against the
  program.
- Accounts with Jupiter Lend banks: the simulation script's pulse_health cannot price them without a same-slot rate
  update (`JuplendLendingStale`), so for those the program comparison is missing; the balances check still ran.
- Not built: withdraw, borrow, repay with collateral (swap), deposits into integration banks, other groups.

## Bundle

`next build`: First Load JS `/` 210 kB and `/w/[address]` 277 kB, **unchanged** (built on 9edcefa and on this branch).
The sheets are separate chunks fetched only when a user opens one: the shared shell 24 kB (8.0 kB gzip), the marginfi
adapter + builder + guard + read 23 kB (8.7 kB gzip), the Kamino one 26 kB (9.2 kB gzip).

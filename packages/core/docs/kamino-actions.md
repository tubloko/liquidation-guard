# Kamino: repay or add collateral

> Public notes for `@kroklabs/core`, from the Krok Labs app's documentation (2026-12-09, published 2026-12-10). Parts
> that only concern the app (the sheet, its flow and bundle) are left out, and so are the amounts of individual
> obligations; obligations are numbered. Paths are this repository's.

For a Kamino obligation, two transactions signed in the owner's own wallet: **repay part of a debt** (or all of it) and
**add collateral** (deposit more of a token the obligation already holds), from the wallet's balance. Code:
`src/kamino/*` (accounts, build, structural, guard, math, read, constants), the proxy allow-list in
`src/rpc/proxy.ts`. Tests: `test/kaminoActions.test.ts`.

**Status:** every check below passed; **no transaction from the app has been sent yet**.

## Reuse decision (2026-12-09)

Acceptance case: one main-market obligation, repay or deposit from the connected wallet, built in the browser with
`@solana/web3.js` 1.99, simulated through a read-only proxy (allow-listed shapes only) or the user's own RPC, guarded
account by account, and the simulated result equal to our predicted buffer.

| Option (inspected 2026-12-09) | Covers | Gaps for the acceptance case |
|---|---|---|
| `@kamino-finance/klend-sdk` **14.0.1** (npm, published 2026-11-26; `license: MIT` in package.json, no LICENSE file in the package or in the GitHub repo, whose master is at 13.0.3, commit 6a26d6f, 2026-10-20; maintainer `kaminoadmin`; no install / postinstall script) | `KaminoAction.buildRepayTxns` / `buildDepositTxns`: the full sequence, farms, wSOL, elevation-group details, referrer token states | Built on **@solana/kit 8.3** (second Solana stack next to web3.js 1.x; `@solana/compat` to bridge); 14.1 MB unpacked with anchor 0.28, scope / farms / kliquidity SDKs, axios, decimal.js, zstddec; `KaminoMarket.load` reads every reserve of a market (getProgramAccounts shapes the proxy does not forward) before it can build anything. Even lazy-loaded it would be several hundred kB for two instructions. |
| Own builder from the klend IDL | exactly the instructions Kamino's app sends (below) | we maintain ~600 lines (build, guard, structural check, read); IDL changes must be followed (the simulation check catches drift) |

**Decision: own builder.** Interface facts only: the klend IDL 1.25.0 (`dist/idl/klend.json` of klend-sdk 14.0.1,
identical to the repo's `src/idl/klend.json`; MIT package), Anchor discriminators, account offsets computed from the
IDL types, and Kamino's own mainnet transactions. The klend program itself is BUSL-1.1 (GitHub reports the licence as
NOASSERTION); **no klend program source was read or used**. The SDK's `src/classes/action.ts` (MIT) was read to
confirm three behaviours that the transactions also show: the elevation-group repay appends the deposit reserves,
refresh_obligation after a full repay skips the repaid reserve, and `u64::MAX` means "repay all". No SDK code was
copied and no package was added.

## The reference: what Kamino's own app sends

Observed on mainnet on 2026-12-09 (`getSignaturesForAddress` on main-market reserves + `getTransaction`; plain repay
and deposit transactions, flash-loan / leverage transactions left out):

- **Deposit** (existing obligation): `[ATA create idempotent]`, `refresh_reserve` × every reserve of the obligation
  (the deposited one last), `refresh_obligation` (market, obligation, deposit reserves, borrow reserves),
  `deposit_reserve_liquidity_and_obligation_collateral_v2` (17 accounts: unset optional accounts = the klend program
  id; farm accounts set when the reserve has a collateral farm), compute budget. For SOL: transfer + SyncNative into the
  owner's wSOL account before, CloseAccount after.
- **Repay**: `refresh_reserve` × every reserve, `refresh_obligation`, `repay_obligation_liquidity_v2` (13 accounts, plus
  the deposit reserves when the obligation is in an elevation group), compute budget. Kamino's deleverage transactions
  also refresh again after the repay, and use `u64::MAX` as the amount to repay a whole debt.
- `refresh_reserve`: reserve, market, Pyth / Switchboard price / Switchboard TWAP (unset = program id), Scope feed.
- No `refresh_obligation_farms_for_reserve`: the v2 instructions refresh farms themselves.

Offsets read by `src/kamino/accounts.ts` give exactly the accounts those transactions name (test: "reserve offsets give
the accounts Kamino's own deposit transactions name"); the lending-market authority PDA `["lma", market]` matches too.

## The transaction built here

```
SetComputeUnitLimit (120k + 45k per refresh, ≤ 1,000,000)   SetComputeUnitPrice (50,000 µlamports)
[SOL: CreateIdempotent(owner wSOL) · Transfer(owner → own wSOL) · SyncNative]
refresh_reserve × every obligation reserve (action reserve last) · refresh_obligation
repay_obligation_liquidity_v2  |  deposit_reserve_liquidity_and_obligation_collateral_v2
[refresh_reserve × the same reserves · refresh_obligation]        (dropped when the transaction would exceed 1,232 B)
[SOL: CloseAccount(own wSOL → owner)]
```

The trailing refresh makes the program recompute the obligation after the action, so `simulateTransaction` (with
`accounts: [obligation]`) returns **Kamino's own** new values; the app shows that buffer next to ours.

- **Repay all**: amount `u64::MAX`; klend repays exactly what is owed at that slot, so nothing beyond the debt is taken.
  Offered only when the wallet holds the debt + 0.1 %; for SOL that much is wrapped and the rest returns at CloseAccount.
  A typed amount at or above the debt becomes "repay all".
- **Structural check** (`src/kamino/structural.ts`, also run by the proxy for any transaction that calls klend):
  programs Compute Budget / System (Transfer only) / Token (SyncNative, CloseAccount only) / Associated Token
  (CreateIdempotent only) / klend (the four instructions only, exactly one action); the sequence above; one signer = fee
  payer = action owner; no lookup tables; same market and obligation in every refresh; the action reserve refreshed last;
  wrap / close only on the owner's own source account; CU limit ≤ 1,000,000, price ≤ 2,000,000 µlamports.
- **Guard** (`src/kamino/guard.ts`): every account of the action against the freshly read obligation and reserve
  (owner = connected wallet, source = the owner's own token account re-derived for the reserve's token program, supply
  vault, cToken mint / vault, farm state and the obligation's farm PDA `["user", farm, obligation]`, market authority,
  sysvar, farms program); every `refresh_reserve` with its reserve's own oracle accounts; `refresh_obligation` = deposits
  then borrows in slot order; amount and wrapped lamports exactly as entered; every writable account in the message is
  one the action changes. After signing, the signed message must be byte-identical and passes the guard again
  (`verifySignedBytes` in `src/tx/signed.ts`, shared with the Jupiter flow).
- **Refused, with a message**: obligation with a referrer (refresh_obligation would need referrer token states),
  fixed-term debt (`debt_term_seconds > 0`: an early repay can cost the remaining interest), a reserve farm the
  obligation is not set up in (would need `init_obligation_farms_for_reserve`), inactive reserve, not enough balance,
  a transaction over 1,232 B even without the trailing refresh (no lookup tables by design).

## Advice and preview (our math)

`src/kamino/math.ts`, the same rule and prices as the per-wallet borrow positions
([lending-positions.md](lending-positions.md)): C = Σ deposits × liquidation threshold, D = Σ debt × borrow factor
(elevation group: its threshold, factor 1), buffer = 1 − D / C, Scope prices.

- repay leg j for buffer t: a = (D − (1 − t) C) / (p_j w_j), capped at that debt (and flagged when even all of it is short)
- deposit leg i for buffer t: a = (D / (1 − t) − C) / (p_i w_i)
- the new SOL liquidation price is solved on the changed legs exactly as for the position (`solLiquidation`).

The app shows both options for 10 / 20 / 30 % (amount, USD, new buffer, new SOL liquidation price). Fees: network fee
≤ 5,000 + limit × price lamports (≈ 0.00002–0.00005 SOL); Kamino charges no fee on a repay or a deposit (the repaid
amount includes the interest accrued so far).

## Simulation against real obligations (2026-12-09)

A read-only simulation script (part of the private app): obligations from recent klend transactions on main-market
reserves, from the SOL-debt obligations of the main market, and from three other klend markets; the owner as fee payer,
`sigVerify: false`, `replaceRecentBlockhash: true`; amounts the owner's wallet actually holds (30 % of a debt, 20 % of
a deposit, or all of a debt the wallet covers). Obligations are numbered (O1…O27); the market is named by its address
prefix when it is not the main market. "Kamino" = the buffer the program stores after the trailing refresh
(simulated); "before" Kamino = a refresh-only simulation.

| obligation | e-group | action | buffer before: ours / Kamino | predicted after | Kamino after (simulated) | ours − Kamino | simulation |
|---|---|---|---|---|---|---|---|
| O1 | - | repay ALL, USDG | 83.364% / 83.364% | 83.365% | 83.365% | -0.0 bp | OK 294278 / 570000 CU, 869 B |
| O1 | - | deposit SOL (farm) | 83.364% / 83.364% | 83.789% | 83.789% | -0.0 bp | OK 354804 / 570000 CU, 1105 B |
| O2 | - | deposit SOL (farm) | 46.268% / 46.268% | 46.271% | 46.271% | 0.0 bp | OK 368091 / 570000 CU, 1137 B |
| O3 | - | repay USDG (Token-2022) | 74.135% / 74.135% | 74.136% | 74.136% | -0.0 bp | OK 185357 / 390000 CU, 734 B |
| O3 | - | deposit SOL (farm) | 74.135% / 74.135% | 74.153% | 74.153% | -0.0 bp | OK 231143 / 390000 CU, 969 B |
| O4 | - | repay USDC | 57.132% / 57.132% | 57.448% | 57.448% | -0.0 bp | OK 255780 / 480000 CU, 802 B |
| O4 | - | deposit JITOSOL | 57.132% / 57.132% | 63.721% | 63.721% | 0.0 bp | OK 272421 / 480000 CU, 870 B |
| O5 | - | repay USDC | 10.641% / 10.641% | 11.988% | 11.988% | 0.0 bp | OK 171737 / 390000 CU, 734 B |
| O5 | - | deposit cbBTC (farm) | 10.641% / 10.641% | 11.370% | 11.370% | 0.0 bp | OK 201607 / 390000 CU, 866 B |
| O6 | - | deposit SOL (farm) | 17.308% / 17.308% | 18.207% | 18.207% | -0.0 bp | OK 301545 / 480000 CU, 1037 B |
| O7 | - | repay CASH | 9.212% / 9.211% | 9.502% | 9.502% | 0.0 bp | OK 305779 / 570000 CU, 902 B |
| O8 | - | repay USDC | 8.067% / 8.067% | 8.080% | 8.080% | -0.0 bp | OK 382006 / 660000 CU, 972 B |
| O8 | - | deposit SOL (farm) | 8.067% / 8.067% | 8.200% | 8.200% | -0.0 bp | OK 439106 / 660000 CU, 1207 B |
| O9 | - | deposit SOL (farm) | 42.950% / 42.950% | 45.402% | 45.402% | -0.0 bp | OK 239950 / 390000 CU, 969 B |
| O10 | - | deposit SOL (farm) | 29.776% / 29.776% | 29.782% | 29.782% | 0.0 bp | OK 434245 / 660000 CU, 1173 B |
| O11 | 2 | repay SOL | 18.486% / 18.486% | 24.218% | 24.218% | 0.0 bp | OK 217698 / 390000 CU, 838 B |
| O12 | 2 | repay SOL | 12.634% / 12.634% | 38.844% | 38.844% | 0.0 bp | OK 219180 / 390000 CU, 838 B |
| O13 | 2 | repay SOL | 12.162% / 12.162% | 13.575% | 13.575% | 0.0 bp | OK 217571 / 390000 CU, 838 B |
| O14 | 2 | repay ALL, SOL | 58.935% / 58.935% | debt cleared | 100.000% (no debt) | — | OK 206409 / 390000 CU, 837 B |
| O15 | 2 | repay SOL | 14.695% / 14.695% | 16.274% | 16.274% | 0.0 bp | OK 215442 / 390000 CU, 838 B |
| O15 | 2 | deposit JupSOL | 14.695% / 14.695% | 14.712% | 14.712% | 0.0 bp | OK 202254 / 390000 CU, 802 B |
| O16 | 2 | repay SOL | 12.603% / 12.603% | 17.459% | 17.459% | 0.0 bp | OK 213776 / 390000 CU, 838 B |
| O17 | 2 | repay SOL | 13.803% / 13.803% | 13.979% | 13.979% | 0.0 bp | OK 215492 / 390000 CU, 838 B |
| O18 | - | deposit USDC (farm) | 78.909% / — | 80.536% | — | — | FAIL InvalidAccountForFee: the owner is not a system account (a program-owned / multisig owner cannot pay fees; it cannot connect a wallet either) |
| O19 (47tf…) | - | repay USDC | 21.758% / 21.758% | 21.758% | 21.758% | 0.0 bp | OK 187633 / 390000 CU, 734 B |
| O19 (47tf…) | - | deposit ONyc | 21.758% / 21.758% | 34.798% | 34.798% | 0.0 bp | OK 197493 / 390000 CU, 802 B |
| O20 (47tf…) | - | repay USDG (farm) | 22.476% / 22.476% | 22.530% | 22.530% | 0.0 bp | OK 216151 / 390000 CU, 798 B |
| O21 (47tf…) | - | repay USDC | 21.392% / 21.392% | 27.168% | 27.168% | 0.0 bp | OK 188426 / 390000 CU, 734 B |
| O21 (47tf…) | - | deposit ONyc | 21.392% / 21.392% | 28.061% | 28.061% | 0.0 bp | OK 197034 / 390000 CU, 802 B |
| O22 (DxXd…) | - | repay ALL, USDC (farm) | 12.094% / 12.094% | debt cleared | 100.000% (no debt) | — | OK 177938 / 390000 CU, 829 B |
| O22 (DxXd…) | - | deposit JLP (farm) | 12.094% / 12.094% | 12.159% | 12.159% | 0.0 bp | OK 208844 / 390000 CU, 898 B |
| O23 (DxXd…) | - | repay PYUSD (Token-2022) | 9.574% / 9.574% | 9.574% | 9.574% | 0.0 bp | OK 188048 / 390000 CU, 766 B |
| O24 (DxXd…) | - | deposit JLP (farm) | 9.451% / 9.451% | 16.391% | 16.391% | 0.0 bp | OK 207548 / 390000 CU, 898 B |
| O25 (5wJe…) | - | repay USDC (farm) | 53.529% / 53.529% | 53.529% | 53.529% | 0.0 bp | OK 200505 / 390000 CU, 798 B |
| O25 (5wJe…) | - | deposit SPYx, dust (1e-8) | 53.529% / 53.529% | 53.529% | — | — | FAIL klend InvalidAmount (6003): a dust deposit that mints 0 cTokens; the program's message is shown and no signing is offered |
| O26 (5wJe…) | - | deposit SPYx (Token-2022) | 31.540% / 31.540% | 31.543% | 31.543% | 0.0 bp | OK 207988 / 390000 CU, 834 B |
| O27 (5wJe…) | - | repay ALL, USDC (farm) | 100.000% / 100.000% | debt cleared | 100.000% | — | OK 322191 / 570000 CU, 933 B |

The table holds 37 of the run's 41 rows; the four left out are tiny amounts of rows already shown (O6 repay,
O20 deposit, O27 deposit, O24 repay; all OK at 0.0 bp). Summary (this run; two earlier runs gave the same result):

- **39 of 41 simulations succeeded** on 27 obligations in 4 klend markets (main, `47tf…`, `DxXd…` = JLP market,
  `5wJe…`), covering partial repays, **repay all** (u64::MAX), **SOL debt** (wSOL wrap / close), **elevation group 2**
  (deposit reserves appended), **farm-enabled reserves** on both the collateral and the debt side, and **Token-2022**
  debts and deposits (USDG, PYUSD, SPYx). The two failures are not builder faults (above).
- **Predicted vs Kamino-computed buffer: 36 comparisons, all within 0.05 bp** (printed as 0.0 bp); our "before" buffer
  equals Kamino's refresh-only value in every row (one at 0.1 bp).
- Compute: at most 439,106 CU used, ≤ 67 % of the limit set; largest transaction 1,207 B (with the trailing refresh).
- Stop rule (two failed attempts → stop): not triggered; the first build simulated and matched.
- The browser path was also exercised in the app with a watched (not connected) wallet: preview → "Max (wallet)" →
  Check & simulate through the proxy → "Simulated OK", buffer after 8.44 % (Kamino) · ours 8.44 %, no sign button.

## Not verified / not supported

- **No real send.** Signing, broadcast and the confirmed state are unit-tested only.
- Referrer obligations, fixed-term debt, un-initialised reserve farms: refused with a message (none appeared in the
  samples, so these paths are untested on chain). Obligations too large for 1,232 B without lookup tables: refused.
- Repay with collateral (swap), withdraw, borrow: not built.
- Kamino markets other than the main market build and simulate with the same code (rows above); their read-side parity
  is less checked ([lending-positions.md](lending-positions.md)).

# Jupiter Perps: reduce (close part of a position)

> Public notes for `@kroklabs/core`, from the Krok Labs app's documentation (2026-12-10, published the same day).
> Parts that only concern the app (the sheet, tracking, metrics) are left out, and so are the values of individual
> positions; rows are numbered. Paths are this repository's.

A user-signed action that closes part of a Jupiter Perps position's size and leaves all the collateral in it, so
leverage falls and the liquidation price moves away: the perps counterpart of "repay part of the debt". Same trust
model as add collateral: build → guard → simulate → review → `signTransaction` only → signed-bytes check → own
broadcast → tracking from chain data.

Status: **built and simulated on mainnet; no transaction from the app has been sent yet.**

## 1. How Jupiter does it (observed, not assumed)

Sources: the program's own Anchor IDL account (on chain, `anchor:idl` of `PERPH…`, version 0.1.0, 59 instructions,
read 2026-12-10; the GitHub IDL that Jupiter's docs link to is older and lacks `instantDecreasePosition2`,
`closePositionRequest3`, `swapWithTokenLedger`); 2,366 successful program transactions in a row (getSignaturesForAddress
+ getTransaction, ~10:30 UTC); Jupiter's docs; the Perps API's own OpenAPI document (`perps-api.jup.ag/v1/docs`).
Nothing third-party was copied or run; the probe and simulation scripts are our own (part of the private app).

Two execution paths exist:

| | Instant (what jup.ag uses) | Request (what we build) |
|---|---|---|
| Instruction | `instantDecreasePosition2` (219 in the sample) | `createDecreasePositionMarketRequest` (21), executed by the keeper's `decreasePosition4` / `decreasePositionWithInternalSwap` + `closePositionRequest3` |
| Signers | owner **+ Jupiter keeper + Jupiter API keeper** (3 signatures); preceded by Ed25519 + Doves oracle updates | owner only |
| Who sends | the user signs, Jupiter's API co-signs and submits (`POST /transaction/execute`) | anyone; the keeper picks the request up |
| Partial close | 69 of 77 non-entire instant decreases withdrew collateral in proportion (leverage unchanged) | `collateralUsdDelta` is free; we set 0 |

Jupiter's docs: "Closing a position from jup.ag uses this path by default" (instant, technical reference); the
PositionRequest page: request accounts "are closed as soon as the request is executed or rejected". The instant path
needs Jupiter's two co-signatures, so a third-party app cannot produce it on its own.

**Request path, measured.** All 21 requests in the sample were executed: keeper transaction 1–5 slots (0–1 s) later,
`decreasePositionX` and `closePositionRequest3` in one transaction, two keeper keys. Shapes seen: `[CU, CU, ATA, ATA,
request]`, `[CU, ATA, request]`, `[CU, CU, request]` (with a lookup table). Checked 21/21:
request PDA = `["position_request", position, counter u64 LE, [2]]` (an increase uses `[1]`); `receivingAccount` =
ATA(desiredMint, owner); `positionRequestAta` = ATA(desiredMint, request). A SOL payout arrives as **native SOL**
(the owner's lamports rose, the wSOL account stayed at 0 in the executed transaction).

**Settlement, from the 21 `DecreasePositionEvent`s.** fee = position fee on the closed size (`decreasePositionBps` +
price-impact bps, e.g. 6 + 1 bps) + the **whole position's** outstanding borrow fee; PnL realised on the closed size
only; payout = collateralUsdDelta + PnL − fees; collateral falls by collateralUsdDelta. With collateralUsdDelta = 0 and
a net loss, the loss comes out of the collateral (checked in simulation, §4).

**Jupiter's Perps API.** `POST /v1/positions/decrease` (OpenAPI 0.0.1) returns a request-path transaction
(`requireKeeperSignature: false`). Asked for a 25 % reduce with `collateralUsdDelta: "0"`, it built `[CU limit, CU
price, createDecreasePositionMarketRequest, Token CloseAccount(owner's wSOL account)]` with an address lookup table,
`entirePosition: Some(false)` and a bound 2 % from the mark, and replaced `collateralUsdDelta` with a proportional
withdrawal, so leverage stayed the same and the liquidation price barely moved. No terms of use are attached to the
API document; Jupiter's developer docs call the Perps API a work in progress.

## 2. Decision: own builder

| Against the acceptance case (reduce size, keep collateral, every instruction verified, no new signing trust) | Own builder | API-built transaction |
|---|---|---|
| Keeps collateral (moves the liquidation price) | yes (`collateralUsdDelta = 0`) | no: the API overrode 0 with a proportional withdrawal |
| Guard can verify every instruction | yes, exact shape | possible, but needs lookup-table resolution (we refuse ALTs) and an extra Token CloseAccount rule |
| New trust in a server | none | the API picks the bound, counter and collateral; we would have to re-check all of it anyway |
| Terms / stability | program + on-chain IDL | "work in progress", no terms published |
| Same instruction as Jupiter's own builder | yes (byte-identical layout; `test/reducePosition.test.ts` re-encodes the API's and 3 mainnet requests' instruction data) | — |

Stop rule ("two serious attempts to build and simulate the same shape"): not reached. The first build simulated on
every tested position.

## 3. What is built and checked

- `src/tx/reduceBuild.ts`: `[SetComputeUnitLimit, SetComputeUnitPrice, (USDC/USDT only) ATA CreateIdempotent for the
  owner's receiving account, createDecreasePositionMarketRequest]`. Params: `collateralUsdDelta 0`, `sizeUsdDelta` =
  chosen share (25/50/75 %, custom up to 90 %, or the smallest whole percent that reaches a target distance,
  `fractionForDistance` in `src/risk-core/jupiterMath.ts`), `priceSlippage` = mark × (1 − s) for a long (min price) /
  × (1 + s) for a short (max price), s ∈ {0.5, 1 (default), 2, 3 %}, `jupiterMinimumOut None`, `entirePosition None`,
  random counter. desiredMint = the collateral token (no swap). SOL: no token account is created (paid out as SOL; the
  request does not need the wSOL account, simulated on 4 SOL longs with and without one). The whole position: §6.
- `src/tx/reduceStructural.ts` (in the browser and in the proxy): only ComputeBudget, Associated Token and Perps; exact
  sequences `cuLimit,cuPrice,ataCreateIdempotent,perpsDecrease` (tokens) or `cuLimit,cuPrice,perpsDecrease` (wSOL);
  one signer = fee payer = request owner; no lookup tables; CU caps; `collateralUsdDelta = 0`, size > 0, no swap,
  not entire; the ATA instruction may only create the owner's own receiving account for the paid-out mint.
- `src/tx/reduceGuard.ts`: every one of the 16 accounts re-derived (perpetuals PDA, request PDA from the counter in the
  data, both ATAs), flags exact, the **position read-only**, the only writable accounts in the message: owner,
  receiving account, request, request ATA; size = what the user chose and < the position; bound within the band.
- Proxy rules (`src/rpc/proxy.ts`): a transaction carrying the decrease-request discriminator is checked with the
  reduce rules; everything else keeps its rule.
- Signed bytes: `verifySignedReduce` (byte-identical message, one signature, guard again).
- Tracking after signing (in the app, chain data only): filled = the position's `sizeUsd` fell (read at or after the
  transaction's slot); request gone with the size unchanged = closed by the keeper without execution.

## 4. Verification

**Unit** (`test/reducePosition.test.ts`): data layout and byte parity with 3 mainnet requests + the API-built one; PDA
seed; builder shapes (USDC, SOL); guard tamper cases (size, collateral withdrawal, swap, entire flag, unbounded /
out-of-band bound, extra transfer, duplicated / reordered / missing ATA, ATA for someone else, swapped receiving account
/ request PDA / mint / position, writable position, second signer, lookup table, other fee payer, CU fee bomb,
add-vs-reduce cross-acceptance); the proxy relay rule; signed bytes; settlement math (profit, loss, fees, liquidation
moving away for long and short, refusals); `fractionForDistance`.

**Mainnet simulation** (2026-12-10 ~11:05 UTC, read-only: owner as fee payer, `sigVerify: false`,
`replaceRecentBlockhash: true`; 25 % of each of 14 positions; Δ = program − ours at the program's execution price):

| # | Market, side | Request sim (CU) | Keeper step | Settlement: program vs ours |
|---|---|---|---|---|
| R1 | BTC long | OK 104,056 | to 6042 | fee, PnL, payout Δ $0 |
| R2 | SOL long | OK 118,906 (no ATA) | to 6042 | fee, PnL, collateral after Δ $0 |
| R3 | SOL short | OK 101,179 | to 6042 | fee, payout Δ $0 |
| R4 | BTC short | OK 101,228 | to 6042 | fee, payout Δ $0 |
| R5 | ETH short | OK 108,679 | to 6042 | fee, payout Δ $0 |
| R6 | ETH long | OK 95,056 | no recent execution to copy | no instant template |
| R7 | BTC long | OK 87,556 | to 6042 | fee, payout Δ $0 |
| R8 | SOL long | OK 108,406 (no ATA) | to 6042 | loss case: collateral after Δ $0 |
| R9 | SOL short | OK 95,179 | to 6042 | program: InvalidPositionState (6009), see §5 |
| R10 | BTC short | OK 107,179 | to 6042 | loss case: collateral after Δ $0 |
| R11 | ETH short | OK 104,179 | to 6042 | collateral after Δ $0 |
| R12 | ETH long | OK 87,556 | no recent execution to copy | no instant template |
| R13 | BTC long | OK 89,056 | to 6042 | loss case: collateral after Δ $0 |
| R14 | SOL long | OK 114,406 (no ATA) | to 6042 | loss case: fee and collateral after Δ $0.0001 |

- Request: 14/14 simulate OK, all six market / side / collateral kinds, guard OK on each. A second run (20 positions,
  ~11:20 UTC) gave the same: 20/20 request OK, 17 keeper steps to 6042, 16 settlements equal to ours to $0.0000, the
  same SOL short at 6009. In every row with a preview, the computed liquidation price moved away from the mark.
- Keeper step: the request followed by the keeper's own `decreasePosition4` + `closePositionRequest3` (accounts copied
  from a recent execution of the same pair, keeper as an unverified signer, Doves prices as on chain). 12/12 reach the
  program's `RequestUpdatedTooRecent` (6042): a simulation runs in one slot and the keeper must act in a later one, so
  the keeper instruction accepted the accounts, the keeper and the oracle prices but its execution cannot be simulated.
- Settlement: the program's instant variant with the same size and `collateralUsdDelta 0` (keeper and API keeper as
  unverified signers, `requestTime` 20 s back like the API's): 11/12 executed; fee, position fee, borrow fee, PnL,
  collateral after and payout equal our `reduceAfter` (`src/risk-core/jupiterMath.ts`) at the program's execution price
  to ≤ $0.0001 (profit and loss cases, long and short, SOL / ETH / BTC). An earlier run the same day: 10 positions
  settled, same result.
- In the app with a watch-only wallet: Reduce 25 % previewed the liquidation price moving away; "To distance 2 %" chose
  37 %; Check & simulate went through the proxy and showed "What you sign" with the simulation passed and no sign
  button (not the owner).

## 5. Not verified / open

- **No real send.** Nothing from the app has landed yet.
- The keeper's request-path execution cannot be simulated (one slot); settlement was checked through the instant
  variant, which shares the program's decrease code, plus the 21 real executed requests.
- One position (SOL short at 1.1× leverage) made the instant variant fail with `InvalidPositionState` at
  `instant_decrease_position2.rs:334`: closing 25 % would leave more collateral than size (0.8×). The app refuses any
  share that leaves leverage below 1× (inferred from this one case; the exact rule is not published).
- A request the keeper rejects (price past the bound) was not observed in the sample; the wording follows Jupiter's
  docs ("closed as soon as the request is executed or rejected"). Owners can also close requests themselves
  (`closePositionRequest3` without a keeper, 77 owner-signed in the sample, likely TP/SL and limit orders); not offered.
- The preview uses Jupiter's mark price; the keeper uses the Doves oracle price at execution.

## 6. Whole position and USDC payout (2026-12-10)

**How Jupiter does it.** The Perps API's `POST /v1/positions/decrease` with `entirePosition: true` (it requires
`sizeUsdDelta` and `collateralUsdDelta`, sent as "0") built `collateralUsdDelta 0, sizeUsdDelta 0, entirePosition
Some(true), jupiterMinimumOut None`, a bound 2 % from the mark; for a SOL long paid in SOL it added a Token
CloseAccount of the owner's wSOL account, for USDC payouts nothing else. The full closes in the mainnet sample have the
same data (size 0, collateral 0, Some(true)). A long paid in USDC (`desiredMint` USDC, request ATA in USDC) carries **no
jupiterMinimumOut** in both the API's request and the 2 mainnet ones: the keeper executes
`decreasePositionWithInternalSwap` and swaps in Jupiter's own pool at the oracle price, so the price bound is the only
protection (as in Jupiter's own requests). Settlement read from those 2 executions: payout USD = collateral + PnL − fees,
then `PoolSwapEvent`: USDC = amount − floor(amount × feeBps / 1e4), feeBps 8 (BTC) and 12 (SOL), dynamic.

**What changed.**
- Builder: `entire` → size 0, `entirePosition Some(true)`; `desiredMint` USDC for a long (owner's USDC account created
  idempotently, the token path).
- Structural rule (browser + proxy): either a part (size > 0, entirePosition None) or the whole (size 0, Some(true));
  `Some(false)` refused; jupiterMinimumOut must be None; collateral withdrawal 0; the payout mint must be the collateral
  custody's own token, or USDC when that custody is SOL / ETH / BTC (a long). Everything else unchanged.
- Guard: the intent says part or whole, and its payout mint must pass the same rule.
- Math: `closeAllAfter` / `previewCloseAll` (payout = collateral + PnL − close fee on the full size − borrow fee, 0 when
  under water); `usdcAfterSwap` (the pool's rounding); the preview uses 12 bps as an estimate and says so.
- Tracking (app): a whole close is filled when the position's size is 0 (the account stays with size 0); a smaller but
  open position is "unknown"; unchanged + request gone = closed by the keeper.

**Acceptance (mainnet simulation, 2026-12-10 ~12:00 UTC, read-only):**

| Case | Request sim | Keeper step | Settlement vs ours |
|---|---|---|---|
| Whole position, collateral token (12 positions, all 6 kinds) | 11/12 OK; 1 failed: the owner held less SOL than the request rent (the app's balance check refuses it first) | 5 reach 6042; 6 had no recent execution of their pair to copy | 8/8 instant-variant settlements equal ours to $0.0000 (fee, position fee, borrow fee, PnL, payout; size and collateral 0 after) |
| Part, USDC (8 longs: SOL, ETH, BTC) | 8/8 OK | with the 2 internal-swap executions copied: 6/6 SOL and BTC reach 6042 through `decreasePositionWithInternalSwap`; ETH: none to copy | the 2 mainnet internal-swap executions: payout identity and pool rounding exact (unit test) |
| Whole position, USDC (6 longs) | 6/6 OK | — | same as above |

Examples (whole, collateral token): a BTC short, a BTC long and a SOL long, from under $1k to over $80k of size: the
program's payout equalled ours to the cent in each. In the app (watch-only SOL long): "All" with USDC previewed the
payout in USDC; Check & simulate passed and the review read "You close your whole SOL Long … paid out in USDC".

Unit tests added for this step: the API's full-close and USDC request data re-encoded byte for byte, part/whole intent
mismatches, Some(false), USDC for a long accepted, USDT/ETH for a SOL long and USDC for a USDT short refused, the token
path required for a USDC payout, the proxy on both, settlement identities.

**Not verified:** the pool's swap fee for a given amount (dynamic; the preview uses 12 bps); the USDC settlement only
on 2 real executions (the instant variant swaps through Jupiter's aggregator instead of the pool, so it cannot check
it); ETH internal-swap keeper step (no execution to copy); still no real send.

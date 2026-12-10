# Jupiter Perps: reduce (close part of a position)

2026-12-10. A user-signed action that closes part of a Jupiter Perps position's size and leaves all the collateral in
it, so leverage falls and the liquidation price moves away: the perps counterpart of "repay part of the debt". Same
trust model as add collateral (`lib/tx/*`): build → guard → simulate → review → `signTransaction` only → signed-bytes
check → our own broadcast → tracking from chain data.

Status: **built and simulated on mainnet, never sent.** The first real send is the owner's decision (below).

## 1. How Jupiter does it (observed, not assumed)

Sources: the program's own Anchor IDL account (on chain, `anchor:idl` of `PERPH…`, version 0.1.0, 59 instructions,
read 2026-12-10; the GitHub IDL that Jupiter's docs link to is older and lacks `instantDecreasePosition2`,
`closePositionRequest3`, `swapWithTokenLedger`); 2,366 successful program transactions in a row (getSignaturesForAddress
+ getTransaction, ~10:30 UTC); Jupiter's docs; the Perps API's own OpenAPI document (`perps-api.jup.ag/v1/docs`).
Nothing third-party was copied or run; scripts are ours (`scripts/jupiter-reduce-sim.ts`, scratch probes).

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

**Official API.** `POST /v1/positions/decrease` (OpenAPI 0.0.1) returns `serializedTxBase64` +
`requireKeeperSignature: false`: a request-path transaction. Built for one SOL long at 25 % with
`collateralUsdDelta: "0"`, it came back as `[CU limit, CU price, createDecreasePositionMarketRequest, Token
CloseAccount(owner's wSOL account)]` with an address lookup table, `entirePosition: Some(false)`, a bound 2 % under the
mark, and `collateralUsdDelta` replaced by a proportional withdrawal ($1,001 of $5,216), so its quote kept leverage at
9.98× and barely moved the liquidation price. No terms of use are attached to the API document; Jupiter's developer
docs say "The Perps API is still a work in progress, stay tuned!".

## 2. Decision: own builder

| Against the acceptance case (reduce size, keep collateral, every instruction verified, no new signing trust) | Own builder | perps-api-built transaction |
|---|---|---|
| Keeps collateral (moves the liquidation price) | yes (`collateralUsdDelta = 0`) | no: the API overrode 0 with a proportional withdrawal |
| Guard can verify every instruction | yes, exact shape | possible, but needs lookup-table resolution (we refuse ALTs) and an extra Token CloseAccount rule |
| New trust in a server | none | the API picks the bound, counter and collateral; we would have to re-check all of it anyway |
| Terms / stability | program + on-chain IDL | "work in progress", no terms published |
| Same instruction as Jupiter's own builder | yes (byte-identical layout; `test/reducePosition.test.ts` re-encodes the API's and 3 mainnet requests' data) | — |

Stop rule ("two serious attempts to build and simulate the same shape"): not reached. The first build simulated on
every tested position.

## 3. What the app builds and checks

- `packages/core/src/tx/reduceBuild.ts`: `[SetComputeUnitLimit, SetComputeUnitPrice, (USDC/USDT only) ATA CreateIdempotent for the
  owner's receiving account, createDecreasePositionMarketRequest]`. Params: `collateralUsdDelta 0`, `sizeUsdDelta` =
  chosen share (25/50/75 %, custom up to 90 %, or the smallest whole percent that reaches a target distance),
  `priceSlippage` = mark × (1 − s) for a long (min price) / × (1 + s) for a short (max price), s ∈ {0.5, 1 (default), 2,
  3 %}, `jupiterMinimumOut None`, `entirePosition None`, random counter. desiredMint = the collateral token (no swap).
  SOL: no token account is created (paid out as SOL; the request does not need the wSOL account, simulated on 4 SOL
  longs with and without one). Closing 100 % is left to Jupiter's own app.
- `packages/core/src/tx/reduceStructural.ts` (browser and `/api/rpc`): only ComputeBudget, Associated Token and Perps; exact
  sequences `cuLimit,cuPrice,ataCreateIdempotent,perpsDecrease` (tokens) or `cuLimit,cuPrice,perpsDecrease` (wSOL);
  one signer = fee payer = request owner; no lookup tables; CU caps; `collateralUsdDelta = 0`, size > 0, no swap,
  not entire; the ATA instruction may only create the owner's own receiving account for the paid-out mint.
- `packages/core/src/tx/reduceGuard.ts`: every one of the 16 accounts re-derived (perpetuals PDA, request PDA from the counter in the
  data, both ATAs), flags exact, the **position read-only**, the only writable accounts in the message: owner,
  receiving account, request, request ATA; size = what the user chose and < the position; bound within the band.
- `/api/rpc` (`packages/core/src/rpc/proxy.ts`): a transaction carrying the decrease-request discriminator is checked with the reduce
  rules; everything else keeps its rule.
- Signed bytes: `verifySignedReduce` (byte-identical message, one signature, guard again).
- Tracking: the same watcher as add collateral with a `kind: "reduce"` record (own localStorage key; either kind blocks
  a new request on that position). Filled = position `sizeUsd` fell (read at or after the transaction's slot); request
  gone with the size unchanged = closed by the keeper without execution; size 0 = "unknown" (not ours).
- Metrics: the same `jupiter.preview|simulate|sign` steps (no new names; Kamino counts repay and add under one name too).

UI: `components/collateral/ReduceSheet.tsx` (lazy), tabs "Add collateral | Reduce" in both Jupiter sheets; a
secondary "Reduce" button next to "Add collateral" on owner rows and on the Closest card; phones keep their one action
(the sheet's tab offers Reduce); alert links stay `act=add`. Method page: "Reduce".

## 4. Verification

**Unit** (`test/reducePosition.test.ts`, 33 tests; suite 818 green): data layout and byte parity with 3 mainnet requests
+ the API-built one; PDA seed; builder shapes (USDC, SOL); guard tamper cases (size, collateral withdrawal, swap,
entire flag, unbounded / out-of-band bound, extra transfer, duplicated / reordered / missing ATA, ATA for someone else,
swapped receiving account / request PDA / mint / position, writable position, second signer, lookup table, other fee
payer, CU fee bomb, add-vs-reduce cross-acceptance); `/api/rpc` relay; signed bytes; settlement math (profit, loss,
fees, liquidation moving away for long and short, refusals); `fractionForDistance`; tracking and pending keys.

**Mainnet simulation** (`npx tsx scripts/jupiter-reduce-sim.ts --n 14 --pages 2`, 2026-12-10 ~11:05 UTC, owner as fee
payer, `sigVerify: false`, `replaceRecentBlockhash: true`; 25 % of each position; ids are short hashes):

| Position | Request sim (CU) | Keeper step | Settlement (program vs ours) | Liq. price · distance (preview) |
|---|---|---|---|---|
| 123e21 BTC long $6,928 | OK 104,056 | to 6042 | fee $1.21 Δ0 · pnl +1.97 · paid $0.75 | 47,344.60 → 47,156.30 · 1.0 → 1.4 % |
| cefac9 SOL long $2,255 | OK 118,906 (no ATA) | to 6042 | fee $0.40 Δ0 · pnl +0.04 · coll 28.49 → 28.13 Δ0 | 59.03 → 58.78 · 1.0 → 1.4 % |
| 54d585 SOL short $1,733 | OK 101,179 | to 6042 | fee $0.37 Δ0 · paid $9.61 Δ0 | 62.08 → 62.49 · 4.1 → 4.8 % |
| dbc9e5 BTC short $1,759 | OK 101,228 | to 6042 | fee $0.31 Δ0 · paid $7.46 Δ0 | 60,076.85 → 63,916.26 · 25.6 → 33.7 % |
| cae33e ETH short $10,661 | OK 108,679 | to 6042 | fee $2.00 Δ0 · paid $38.10 Δ0 | 1,487.19 → 1,489.74 · 1.8 → 2.0 % |
| 466637 ETH long $934 | OK 95,056 | no recent execution to copy | no instant template | — |
| 0fbeb9 BTC long $1,772 | OK 87,556 | to 6042 | fee $0.31 Δ0 · paid $0.34 Δ0 | 47,248.44 → 47,035.54 · 1.2 → 1.6 % |
| 13e6b0 SOL long $12,154 | OK 108,406 (no ATA) | to 6042 | fee $2.22 · pnl −23.17 · coll 279.27 → 253.88 Δ0 | 58.86 → 58.57 · 1.3 → 1.8 % |
| 4bef15 SOL short $1,891 | OK 95,179 | to 6042 | program: InvalidPositionState (6009) | see §5 |
| ee8e75 BTC short $23,887 | OK 107,179 | to 6042 | fee $4.19 · pnl −8.08 · coll 2,388.85 → 2,376.58 Δ0 | 52,411.11 → 53,973.58 · 9.6 → 12.9 % |
| a6349c ETH short $401 | OK 104,179 | to 6042 | fee $0.07 · pnl +0.02 · coll 26.72 → 26.66 Δ0 | 1,555.03 → 1,587.32 · 6.4 → 8.6 % |
| f0f681 ETH long $68 | OK 87,556 | no recent execution to copy | no instant template | — |
| 4e52d6 BTC long $738 | OK 89,056 | to 6042 | fee $0.13 · pnl −7.24 · coll 57.09 → 49.72 Δ0 | 46,063.88 → 45,445.57 · 3.7 → 5.0 % |
| 1b7c70 SOL long $15,891 | OK 114,406 (no ATA) | to 6042 | fee $2.79 Δ$0.0001 · pnl −22.19 · coll Δ$0.0001 | 56.99 → 56.07 · 4.4 → 6.0 % |

- Request: 14/14 simulate OK, all six market / side / collateral kinds, guard OK on each. A second run (20 positions,
  ~11:20 UTC) gave the same: 20/20 request OK, 17 keeper steps to 6042, 16 settlements equal to ours to $0.0000, the
  same SOL short at 6009.
- Keeper step: the request followed by the keeper's own `decreasePosition4` + `closePositionRequest3` (accounts copied
  from a recent execution of the same pair, keeper as an unverified signer, Doves prices as on chain). 12/12 reach the
  program's `RequestUpdatedTooRecent` (6042): a simulation runs in one slot and the keeper must act in a later one, so
  the keeper instruction accepted the accounts, the keeper and the oracle prices but its execution cannot be simulated.
- Settlement: the program's instant variant with the same size and `collateralUsdDelta 0` (keeper and API keeper as
  unverified signers, `requestTime` 20 s back like the API's): 11/12 executed; fee, position fee, borrow fee, PnL,
  collateral after and payout equal our `reduceAfter` at the program's execution price to ≤ $0.0001 (profit and loss
  cases, long and short, SOL / ETH / BTC). An earlier run the same day: 10 positions settled, same result.
- Build: OK. First Load JS `/w/[address]` and `/wallets` 286 → 287 kB (the tabs and buttons; the sheet, builder and
  guard are a lazy chunk of 31 kB / 10 kB gzip), `/` unchanged at 211 kB.
- Local app (`next dev`, own RPC as SOLANA_RPC_URL, a watch-only wallet with a SOL long): Preview → Reduce tab → 25 %
  showed liq. $58.923 → $58.636 (1.2 → 1.7 %); "To distance 2 %" chose 37 %; Check & simulate went through `/api/rpc`
  (relay rule) and showed "What you sign" with the simulation passed (127,906 CU) and no sign button (not the owner).

## 5. Not verified / open

- **No real send.** Nothing from this app has landed; the sheet says so.
- The keeper's request-path execution cannot be simulated (one slot); settlement was checked through the instant
  variant, which shares the program's decrease code, plus the 21 real executed requests.
- One position (SOL short at 1.1× leverage) made the instant variant fail with `InvalidPositionState` at
  `instant_decrease_position2.rs:334`: closing 25 % would leave more collateral than size (0.8×). The app now refuses
  any share that leaves leverage below 1× (inferred from this one case; the exact rule is not published).
- A request the keeper rejects (price past the bound) was not observed in the sample; the UI's wording follows Jupiter's
  docs ("closed as soon as the request is executed or rejected"). Owners can also close requests themselves
  (`closePositionRequest3` without a keeper, 77 owner-signed in the sample, likely TP/SL and limit orders); not offered.
- Rent "≈ 0.0052 SOL, refunded" is the API's `accountRentLamports` (5,212,080) for request + request ATA.
- The preview uses the perps-api mark; the keeper uses the Doves oracle price at execution.
- Longs are paid in their collateral token (SOL / ETH / BTC); receiving USDC instead (keeper's internal swap) is not
  offered.

## 6. Owner decisions

1. First real send, by the owner from his own wallet on a small position (e.g. 25 % of a ~$50 position), then update
   the "not yet proven" line. Open.
2. "Close all": **yes** (owner, 2026-12-10). Built, §7.
3. USDC payout for longs: **yes** (owner, 2026-12-10). Built, §7.

## 7. Whole position and USDC payout (2026-12-10, owner decisions 2 and 3)

**How Jupiter does it.** perps-api `POST /v1/positions/decrease` with `entirePosition: true` (it requires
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
- Structural rule (browser + `/api/rpc`): either a part (size > 0, entirePosition None) or the whole (size 0,
  Some(true)); `Some(false)` refused; jupiterMinimumOut must be None; collateral withdrawal 0; the payout mint must be
  the collateral custody's own token, or USDC when that custody is SOL / ETH / BTC (a long). Everything else unchanged.
- Guard: the intent says part or whole, and its payout mint must pass the same rule.
- Math: `closeAllAfter` / `previewCloseAll` (payout = collateral + PnL − close fee on the full size − borrow fee, 0 when
  under water); `usdcAfterSwap` (the pool's rounding); the preview uses 12 bps as an estimate and says so.
- Tracking: a whole close is filled when the position's size is 0 (the account stays with size 0); a smaller but open
  position is "unknown"; unchanged + request gone = closed by the keeper.
- Sheet: "All" next to 25 / 50 / 75 %; "Receive SOL | USDC" (ETH, BTC) for longs; the whole-close preview lists
  collateral, fees, PnL and the payout; the review says "You close your whole …".

**Acceptance (mainnet simulation, 2026-12-10 ~12:00 UTC, owner as fee payer, read-only):**

| Case | Request sim | Keeper step | Settlement vs ours |
|---|---|---|---|
| Whole position, collateral token (12 positions, all 6 kinds) | 11/12 OK; 1 failed: the owner holds 0.0008 SOL, less than the request rent (the app's balance check refuses it first) | 5 reach 6042; 6 had no recent execution of their pair to copy | 8/8 instant-variant settlements equal ours to $0.0000 (fee, position fee, borrow fee, PnL, payout; size and collateral 0 after) |
| Part, USDC (8 longs: SOL, ETH, BTC) | 8/8 OK | with the 2 internal-swap executions copied (`--tpl`): 6/6 SOL and BTC reach 6042 through `decreasePositionWithInternalSwap`; ETH: none to copy | the 2 mainnet internal-swap executions: payout identity and pool rounding exact (unit test) |
| Whole position, USDC (6 longs) | 6/6 OK | — | same as above |

Examples (whole, collateral token): BTC short $7,420: fee $5.20, PnL −$7.24, payout $482.31 (ours $482.31); BTC long
$808: PnL +$52.81, payout $455.05 (ours $455.05); SOL long $83,218: fee $58.27, payout $4,349.84 (ours $4,349.84).
Local app (watch-only SOL long): All + USDC showed payout ≈ 58.67 USDC; Check & simulate passed (102,649 CU) and the
review read "You close your whole SOL Long … paid out in USDC".

Tests 827 (+9: API full-close and USDC request data re-encoded byte for byte, part/whole intent mismatches,
Some(false), USDC for a long accepted, USDT/ETH for a SOL long and USDC for a USDT short refused, the token path
required for a USDC payout, `/api/rpc` on both, settlement identities, tracking at size 0). Build OK; First Load JS
`/w` 287 → 288 kB at 5bc059b, the sheet chunk 35 kB / 11 kB gzip.

**Not verified:** the pool's swap fee for a given amount (dynamic; the preview uses 12 bps); the USDC settlement only
on 2 real executions (the instant variant swaps through Jupiter's aggregator instead of the pool, so it cannot check
it); ETH internal-swap keeper step (no execution to copy); still no real send.

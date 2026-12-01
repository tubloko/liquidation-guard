# Liquidation Guard

A risk cockpit for Solana perps traders. Paste a wallet (or connect Solflare / Phantom, public key only) and see
every **Jupiter Perps** and **Phoenix** position in one table: exact liquidation price, distance from the mark, PnL, and
what holding the position costs per hour. A market **liquidation map** shows where every open Jupiter Perps position on
SOL, BTC and ETH gets liquidated, rebuilt from chain every 10 minutes.

- **What-if price slider**: drag a market's price and watch every position's PnL, margin buffer, distance and status
  update locally; markers show where you are liquidated, and the map says how much real Jupiter open interest
  liquidates between the slider and your liquidation price.
- **Add collateral on Jupiter**: amount → new liquidation price preview → build → guard → simulate → "what you sign"
  review → sign in your own wallet → keeper fill tracked. The only transaction the app can build.
- **Alerts**: in-tab browser notifications when a position gets closer than your chosen %; optional Telegram alerts.

No keys, no accounts, no custody. The only signature ever requested is the add-collateral transaction you review.

> Status: work in progress for the Solana perps hackathon (December 2026). The add-collateral path is **not yet proven
> on mainnet by our build**: it is byte-identical to real mainnet transactions of the same instruction and passes
> simulation for real positions, but no transaction from this app has landed yet.

## How each number is computed

| Number | Jupiter Perps | Phoenix |
|---|---|---|
| Positions | The 12 position PDAs a wallet can own (`["position", owner, pool, custody, collateralCustody, side]`) plus the 6 custody accounts, in **one** `getMultipleAccounts` call. Fallback when RPC fails: `perps-api.jup.ag/v1/positions`. | `GET perp-api.phoenix.trade/v1/trader/state/{wallet}` (keyless). |
| Liquidation price | Computed in `bigint` from the accounts: max loss = size / maxLeverage + close fee (base + price-impact term) + borrow fee (projected to now from the **collateral** custody's borrow index). Checked against `perps-api.jup.ag` for 189 positions in 149 wallets: all within $0.005. | Phoenix's own value from the trader-state margin block (equal to the program's Hawkeye simulation in our checks). A closed-form estimate is kept for the coming what-if slider. |
| Distance | How far the mark must move against the position, as a % of the mark. | same |
| Carry / hour | **Measured**: growth of the custody's `cumulativeInterestRate` over a ≥ 5 min window (collector snapshot or this session) × size. Until a window exists: ≈ the jump-rate borrow curve at current utilisation. | Funding actually paid (+) or received (−) in the last settled hour (`/v1/users/{wallet}/funding-hourly`). |
| Liquidates first | Same-side Jupiter positions whose liquidation price is between the mark and yours (market snapshot). | — |
| Liquidation map | `getProgramAccounts` per custody pair (memcmp filters, 49-byte slice), each open position's liquidation price with the same code, aggregated into ~0.25% price buckets. **Only buckets are published: no wallet or position addresses.** | — |

Mark prices: `perps-api.jup.ag/v1/market-stats` (Jupiter); position value / size from the trader state (Phoenix).

### What-if slider

One slider per underlying moves the price by a % of the mark; each position is evaluated at its own venue's mark moved by
that %. Jupiter: liquidated iff P ≤ liq (long) / P ≥ liq (short); PnL(P) = size × (P − entry)/entry (sign by side) − close
and borrow fees; margin buffer = collateral + PnL before fees − (size / max leverage + fees), which is exactly 0 at the
liquidation price (tested on every fixture position). Phoenix: PnL = q × (P − entry); margin buffer = equity − maintenance
margin of the subaccount with its other markets held at their current mark. Nothing is fetched while dragging.

### Add collateral (Jupiter Perps)

The transaction is `ComputeBudget` limit + price, [SOL collateral only: create own wSOL account (idempotent), transfer,
SyncNative], **`createIncreasePositionMarketRequest` with `sizeUsdDelta = 0` and no swap**, [wSOL: close own wSOL account].
Jupiter's keeper executes the request seconds later (`increasePosition4`) and refunds the request rent.

Safety sequence, all in code and tests:

1. Fresh read of the position and its custodies; the connected wallet must be the position owner; balance check
   (amount + ~0.006 SOL for refundable rent and fees).
2. `assertOnlyExpectedInstructions` parses the exact bytes to be signed and enforces: allowed programs only (ComputeBudget,
   System, Token, Associated Token, Jupiter Perps), the exact instruction sequence, one signer = fee payer = owner, no
   lookup tables, the request discriminator, size 0, no swap leg, the entered amount, the position's side, a price bound
   within the band around the mark, every one of the 16 accounts derived independently (funding ATA, `perpetuals`, request
   PDA from the counter, request ATA, custodies, mint), transfers only to the owner's own wSOL account, CU limit/price caps,
   and no writable account outside the expected set. 15 tampered-transaction tests.
3. `simulateTransaction` (sigVerify off, as the owner). A failed simulation shows the program error and the sign button
   is not offered.
4. The review panel shows program, instruction, position, exact amount, the escrow account, price bound, fee, CU and the
   raw transaction. A pasted (not connected) wallet sees preview and simulation, never a sign button.
5. `wallet.sendTransaction`; then the signature is confirmed and the position is polled until the collateral rises
   (keeper filled), the request is closed unexecuted (funds returned), or 60 s pass.

`/api/rpc` forwards `simulateTransaction` / `sendTransaction` only for transactions that pass the same structural
allow-list, so the endpoint cannot relay anything else. Parity: our builder reproduces 3 mainnet
`createIncreasePositionMarketRequest` (size 0) instructions byte for byte and the full messages of the 3 spike
transactions that simulated successfully (`test/fixtures/sp2`).

### Alerts

- **In-tab** (no setup): pick a % and turn it on; one notification per crossing (with 0.5 pp hysteresis), banner
  fallback when notifications are blocked. Works only while the tab is open.
- **Telegram** (optional, off unless configured): the site shows "Subscribe in Telegram" →
  `t.me/<bot>?start=<wallet>_<bps>`; `/api/telegram` stores the subscription in Upstash Redis (3 wallets per chat, 300
  total); `.github/workflows/alerts.yml` calls `/api/alerts/run` every 5 min (GitHub runs it every 5–15 min), which
  messages once per crossing (60 min dedupe) and once on recovery. `/status` and `/stop` in the chat.

## Design

Dark by default with a light theme (toggle in the header, stored in the browser), tokens in `app/globals.css`, one small
component layer in `components/ui/` (no UI kit, no chart library: charts are hand-written SVG drawn 1:1 in CSS px).
Risk is always colour + icon + text: Safe (≥ 10% from liquidation), Watch (5–10%), Danger (< 5%), Liquidated. Motion
respects `prefers-reduced-motion`. The what-if chart is itself the slider (a native range input stretched over it), so
keyboard and screen readers get a real slider.

Screenshots (dark and light, desktop 1440 and mobile 375) are in [`docs/screenshots`](docs/screenshots). To retake them
and run the visual smoke check (uses your installed Chrome through `playwright-core`; it stops at the simulation result
and never signs):

```bash
npm run build && npm run start -- --port 3200
npm run screenshots -- --label after            # add --theme light for the light theme
```

`/design` is a sample-data reference of the multi-wallet cockpit (watchlist, wallet groups, switch / verify prompts,
own-RPC setting). It answers 404 unless the server runs with `DESIGN_PREVIEW=1`.

## Run locally

```bash
npm ci
npm run dev          # http://localhost:3000
npm test             # vitest: formulas vs fixtures, what-if, tx parity + guard, proxy allow-list, alerts, map
npm run build
```

No environment variables are required. Optional (see `.env.example`):

| Name | Where | Purpose |
|---|---|---|
| `SOLANA_RPC_URL` | server env / GitHub secret | A separate RPC endpoint for `/api/rpc` and the collector. Server-side only; never exposed to the browser or logs. Default: `https://api.mainnet-beta.solana.com`. |
| `NEXT_PUBLIC_DATA_BASE_URL` | build env | Where the market-map snapshot is read from. Default: this repo's `data` branch on raw.githubusercontent.com; the copy in `public/data` is the fallback. |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `CRON_SECRET`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | server env | Telegram alerts. All five or the feature stays off (routes answer 404). |
| `NEXT_PUBLIC_TELEGRAM_BOT` | build env | Bot username for the subscribe link (hidden when empty). |

#### Telegram alerts setup

1. Create a bot with @BotFather; put its token in `TELEGRAM_BOT_TOKEN` and its username in `NEXT_PUBLIC_TELEGRAM_BOT`.
2. Create a free Upstash Redis database; copy its REST URL and token.
3. Pick two random secrets for `TELEGRAM_WEBHOOK_SECRET` and `CRON_SECRET`; set all of the above in Vercel and redeploy.
4. Register the webhook once:
   `curl "https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://<app>/api/telegram&secret_token=<TELEGRAM_WEBHOOK_SECRET>"`.
5. In GitHub: repository variable `ALERTS_URL = https://<app>/api/alerts/run` and secret `CRON_SECRET`.

Other scripts:

- `npm run snapshot -- --out public/data --no-history` — rebuild the market map locally (keyless; ~20 s).
- `RPC_URL=http://localhost:3000/api/rpc npx tsx scripts/verify-parity.ts jup:<wallet> phx:<wallet>` — compare the app's
  read path with the venues' APIs live.
- `npm run record-fixtures -- <wallet>...` — record new Jupiter test fixtures.

## Architecture

```
Browser ──▶ /api/rpc (Edge, allow-listed read methods + simulate/send of the add-collateral tx only) ──▶ SOLANA_RPC_URL → public RPC
        ──▶ wallet adapter (Solflare/Phantom): public key; signs only the reviewed add-collateral tx
        ──▶ perps-api.jup.ag (mark prices; fallback positions)       ──▶ perp-api.phoenix.trade (trader state, funding)
        ──▶ raw.githubusercontent.com/<repo>/data/*.json  (market map; bundled /data copy as fallback)

GitHub Actions snapshot.yml (every 10 min) ──▶ scripts/snapshot.ts ──▶ commits map-SOL/BTC/ETH.json + index.json to `data`
GitHub Actions alerts.yml (every 5 min, optional) ──▶ /api/alerts/run ──▶ Upstash Redis + Telegram Bot API
```

The `data` branch has its own `vercel.json` with deployments disabled, and `main`'s `vercel.json` disables deployments for
that branch too, so snapshot commits never trigger a build.

```
app/            pages (home, /w/[address] cockpit, /map/[symbol]); api/rpc, api/telegram, api/alerts/run
components/     wallet/, cockpit/, map/, whatif/, collateral/, alerts/, watchlist/, settings/; ui/ = design system (tokens in app/globals.css)
lib/risk-core/  pure math: jupiterMath, jupiterCarry, phoenixMath, unify, carryWindow, types
lib/jupiter/    constants, byte decoders, PDAs, wallet read, prices
lib/phoenix/    keyless REST client
lib/tx/         add-collateral: encoder, builder, wire parser, structural allow-list, guard, flow (read/simulate/track)
lib/alerts/     crossing logic, Telegram webhook/worker with injected store and sender
lib/rpc/        proxy logic (tested) and client
lib/data/       map schema, aggregation, queries, fetch
scripts/        snapshot collector, parity check, fixture recorder
test/           vitest + recorded fixtures
```

## Built during the hackathon vs reused

| Reused (from our own earlier work) | What exactly |
|---|---|
| Research notes and probes (written before this repo) | Jupiter Perps account layouts and offsets, the liquidation-price formula and its two corrections, the borrow-rate (jump-rate) meaning of the custody fields, PDA seeds, the Phoenix trader-state margin block and how its liquidation price compares with Hawkeye. These are facts we had measured; the code here is written for this repo. |
| Small decoding/math modules from those probes | Ported into `lib/jupiter/*`, `lib/risk-core/*` and `lib/phoenix/client.ts` (rewritten to run in the browser without Node `Buffer`). |
| Scaffold conventions from our earlier MIT site | `tsconfig.json`, PostCSS/Tailwind 4 setup, collector secret-scrubbing and fail-soft pattern, cron + commit workflow shape. |

| Built during the hackathon (everything in this repo) |
|---|
| The Next.js app, cockpit, unified position model, positions table, venue status handling |
| The allow-listed RPC proxy and its tests |
| One-call wallet read with seed verification and API fallback |
| Measured-carry window logic, Phoenix last-hour funding carry |
| Market-map collector, bucket format, `data`-branch workflow, histogram page, "liquidates first" query |
| What-if slider math and UI, add-collateral builder/guard/flow and review UI, in-tab and Telegram alerts |
| Test suite and recorded fixtures |

Third-party: Jupiter Perps program and `perps-api.jup.ag`; Phoenix API (`perp-api.phoenix.trade`); the Phoenix liquidation
closed form is re-derived from the Rise SDK documentation (MIT, Ellipsis Labs) without copying code; Solana wallet adapter
(Apache-2.0); Jupiter Perps layouts and formulas as documented by Jupiter and its docs-linked reference repository (facts
only).

## Limits

- The map snapshot is up to ~10 min old (GitHub's scheduler can be later); its age is always shown.
- Jupiter liquidation prices drift toward the mark as borrow fees accrue; the cockpit recomputes them on every refresh.
- Phoenix: when a subaccount has resting orders, the closed-form estimate can differ from Phoenix's value by a few percent;
  the cockpit shows Phoenix's value.
- Add collateral: SOL, USDC and USDT collateral only (BTC/ETH-collateral longs are not offered); not yet proven on
  mainnet by our build (see Status). On `http://localhost` the wallet adapter maps the RPC endpoint to the localnet
  chain, so signing works only on the deployed site; preview and simulation work everywhere.
- Telegram alerts are best-effort (GitHub's scheduler): an early warning, not a guarantee.
- Nothing here is financial advice.

## License

MIT, see [LICENSE](LICENSE).

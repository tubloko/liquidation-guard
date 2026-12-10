# Krok Labs

Liquidation risk cockpit for perps and lending, live on Solana and Hyperliquid. **Liquidation Guard** is its protect feature: alerts (in-tab and Telegram) and
the add-collateral / Kamino and marginfi repay sheets you sign in your own wallet.

> **Repository:** this app repository becomes private at the release (after the hackathon result, December 2026).
> The open core, the liquidation math, venue decoders and transaction checks (`packages/core`, `@kroklabs/core`, MIT),
> is public at https://github.com/tubloko/kroklabs-core (mirrored from `packages/core` by
> `.github/workflows/core-mirror.yml`).

A risk cockpit for Solana perps traders. Paste a wallet (or connect Solflare / Phantom, public key only) and see
every **Jupiter Perps** and **Phoenix** position in one table: exact liquidation price, distance from the mark, PnL, and
what holding the position costs per hour. A market **liquidation map** shows where every open Jupiter Perps position on
SOL, BTC and ETH gets liquidated, rebuilt from chain by GitHub Actions about every 10 minutes (the app shows the snapshot age and stops using snapshots older than 6 h).

- **What-if price slider**: drag a market's price and watch every position's PnL, margin buffer, distance and status
  update locally; markers show where you are liquidated, and the map says how much real Jupiter open interest
  liquidates between the slider and your liquidation price.
- **Add collateral on Jupiter**: amount → new liquidation price preview → build → guard → simulate → "what you sign"
  review → sign in your own wallet → keeper fill tracked.
- **Kamino: repay or add collateral**: for a Kamino obligation, what repaying or depositing takes to reach a chosen
  health buffer, the new buffer and SOL liquidation price, then build → guard → simulate (Kamino's program computes
  the new buffer in the simulation) → review → sign in your own wallet. Own builder from the klend IDL; checks and
  mainnet simulations: [`docs/kamino-actions.md`](docs/kamino-actions.md).
- **marginfi: repay or add collateral** (main group): the same sheet for a marginfi account; one
  `lending_account_repay` / `lending_account_deposit`, the shape marginfi's own app sends; the simulation returns the
  balances the program writes, valued with the row's rule next to ours. Own builder from the marginfi IDL; checks and
  mainnet simulations: [`docs/marginfi-actions.md`](docs/marginfi-actions.md).
- **GMTrade positions** (unverified): every watched wallet's open GMTrade (GMX-Solana) positions, decoded from chain
  with a clean-room implementation of GMX v2's public rules and GMTrade's keeper prices: liquidation price, distance,
  PnL and borrow + funding per hour; they count in "Closest to liquidation", the summary, the what-if slider and the
  alerts. Until they are checked against GMTrade's own numbers they are never shown as Safe. Sources, observations
  and checks: [`docs/gmtrade.md`](docs/gmtrade.md).
- **Hyperliquid positions** (read-only): paste an EVM address (`0x…`) and see that account's Hyperliquid perps, on the
  first perp dex and on HIP-3 dexs: Hyperliquid's own liquidation price, distance on the mark it liquidates on, funding
  per hour and what a liquidation would cost; they count in "Closest to liquidation", the summary, the phone view and
  the alerts (tab and Telegram). Read from the browser via Hyperliquid's public Info API; no actions here, each row
  links to Hyperliquid. Sources, request budget and checks: [`docs/hyperliquid.md`](docs/hyperliquid.md).
- **Borrow positions**: every watched wallet's own Kamino, marginfi and Jupiter Lend positions, decoded from chain:
  collateral and debt legs, health / LTV against the liquidation threshold, the SOL price that liquidates it and the
  distance; they count in "Closest to liquidation", the summary and the alerts. Method, RPC budget, reuse decision and
  parity against each protocol: [`docs/lending-positions.md`](docs/lending-positions.md).
- **Alerts**: in-tab browser notifications when a position (perps; a borrow position by its SOL move, or its health
  buffer when no SOL move liquidates it) gets closer than your chosen %; optional Telegram alerts.
- **Many wallets, one cockpit**: watch any number of wallets (labels, colours, groups; the list is stored only in this browser, while reading positions sends the addresses to the RPC and the Jupiter / Phoenix APIs). Every
  position is tagged by wallet; filter by wallet; totals, the what-if slider and alerts cover all of them.
- **Phones**: phone browsers have no wallet extensions, so on a phone the connect menu offers "Open in Phantom" /
  "Open in Solflare" (their documented `ul/browse` universal links), which reopen the page inside the wallet app's
  browser where the wallet is injected. Not yet tested on a real phone.
- **Your own RPC** (optional): paste an https RPC URL in the header; reads go straight from your browser to it.
- **Lending levels on `/map/SOL`**: Kamino (main market), marginfi and Jupiter Lend borrower debt by the SOL price at
  which it becomes liquidatable, in the same buckets; toggle Perps (default, unchanged) / Lending / Both, with "lending
  debt liquidated by a 5% / 10% move" in the lending views. Rebuilt from chain about every 3 h (a step of the map
  workflow) with its own age shown; aggregates only. Method, RPC budget and parity:
  [`docs/lending-levels.md`](docs/lending-levels.md).
- **Link cards**: `/map/<symbol>` shares as an image with the current ladder (open interest, 5% / 10% numbers, lending
  on SOL, a small histogram) from the latest snapshot.
- **Feedback**: a floating button on every page opens a short form (message, quick tags, optional contact); it reaches
  the developer's Telegram chat. The wallet address is sent only when you tick the box. See [Privacy](app/privacy/page.tsx).
- **Pro alerts waitlist** (coming soon, no billing): a Telegram username or e-mail with explicit consent, stored only
  when Upstash is configured; the block explains what is stored and lets you delete it.

No keys, no accounts, no custody. The only signatures ever requested are the add-collateral and the Kamino / marginfi
repay / add-collateral transactions you review (never `signMessage`).

Page views are counted with Vercel Web Analytics (no cookies). Before a view is counted, `/w/<address>` becomes
`/w/[address]` and query strings are dropped, so wallet addresses never reach analytics (`components/SiteAnalytics.tsx`).

> Status: work in progress for the Solana perps hackathon (December 2026). The add-collateral path is **not yet proven
> on mainnet by our build**: it is byte-identical to real mainnet transactions of the same instruction and passes
> simulation for real positions, but no transaction from this app has landed yet.
> The same holds for the Kamino repay / add-collateral path: it passes simulation on real obligations in four klend
> markets with Kamino's computed buffer matching ours, and has not been sent from this app yet. Likewise the marginfi
> repay / add-collateral path: it passes simulation on main-group accounts (buffer from the simulated balances and from
> the program's own pulse_health matching ours) and has not been sent from this app yet.

## How each number is computed

| Number | Jupiter Perps | Phoenix |
|---|---|---|
| Positions | The 12 position PDAs a wallet can own (`["position", owner, pool, custody, collateralCustody, side]`) plus the 6 custody accounts, in **one** `getMultipleAccounts` call. Fallback when RPC fails: `perps-api.jup.ag/v1/positions`. | `GET perp-api.phoenix.trade/v1/trader/state/{wallet}` (keyless). |
| Liquidation price | Computed in `bigint` from the accounts: max loss = size / maxLeverage + close fee (base + price-impact term) + borrow fee (projected to now from the **collateral** custody's borrow index). Checked against `perps-api.jup.ag` for 189 positions in 149 wallets: all within $0.005. | Phoenix's own value from the trader-state margin block (equal to the program's Hawkeye simulation in our checks). A closed-form estimate is kept for the coming what-if slider. |
| Distance | How far the mark must move against the position, as a % of the mark. | same |
| Carry / hour | **Measured**: growth of the custody's `cumulativeInterestRate` over a ≥ 5 min window (collector snapshot or this session) × size. Until a window exists: ≈ the jump-rate borrow curve at current utilisation. | Funding actually paid (+) or received (−) in the last settled hour (`/v1/users/{wallet}/funding-hourly`). |
| Liquidates first | Same-side Jupiter positions whose liquidation price is between the mark and yours (market snapshot). | — |
| Liquidation map | `getProgramAccounts` per custody pair (memcmp filters, 49-byte slice), each open position's liquidation price with the same code, aggregated into ~0.25% price buckets. **Only buckets are published: no wallet or position addresses.** | — |
| Lending levels (SOL) | One `getProgramAccounts` per protocol for every borrower (Kamino obligations with debt, marginfi accounts, Jupiter Lend positions + ticks), each protocol's own liquidation rule at its own prices, solved for the SOL price that liquidates the borrower (SOL and LSTs move together; positions with a JLP leg are counted, not drawn); ~12 calls per run. Checked on 38 borrowers against Kamino's API, marginfi's program (simulated `pulse_health`) and Jupiter Lend's API amounts (a 39th had no program reference): liquidation prices within 0.31%, most within 0.1% ([parity](docs/lending-levels.md)). Buckets only. | — |

Mark prices: `perps-api.jup.ag/v1/market-stats` (Jupiter); position value / size from the trader state (Phoenix). The Jupiter mark is shown live, stored as each map snapshot's `mark` and drawn on the link card, always attributed as "Powered by Jupiter"; nothing else from Jupiter's API is stored or served: positions, the maps and the lending levels are decoded from chain.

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
2. `assertOnlyExpectedInstructions` parses the exact bytes handed to the wallet for signing and enforces: allowed programs only (ComputeBudget,
   System, Token, Associated Token, Jupiter Perps), the exact instruction sequence, one signer = fee payer = owner, no
   lookup tables, the request discriminator, size 0, no swap leg, the entered amount, the position's side, a price bound
   within the band around the mark, every one of the 16 accounts derived independently (funding ATA, `perpetuals`, request
   PDA from the counter, request ATA, custodies, mint), transfers only to the owner's own wSOL account, CU limit/price caps,
   and no writable account outside the expected set. 15 tampered-transaction tests.
3. `simulateTransaction` (sigVerify off, as the owner). A failed simulation shows the program error and the sign button
   is not offered.
4. The review panel shows program, instruction, position, exact amount, the escrow account, price bound, fee, CU and the
   raw transaction. A pasted (not connected) wallet sees preview and simulation, never a sign button.
5. `wallet.signTransaction` (never sign-and-send). The signed transaction's message must be byte-identical to the
   guarded and simulated message (`packages/core/src/tx/signed.ts`); any change, e.g. a wallet-injected priority-fee or assertion
   instruction, refuses the broadcast and says what changed. The guard runs again on the signed bytes, and the app
   broadcasts exactly those bytes via `/api/rpc` `sendTransaction` (preflight on). A wallet that only offers
   sign-and-send is refused rather than sent an unchecked transaction.
6. Status after signing is derived only from chain data (`lib/tx/status.ts`, `lib/tx/flow.ts` `watchRequest`):
   *sending → submitted → confirmed, waiting for the keeper → filled / closed without a fill*, plus *failed* (landed
   with an error: fee only), *expired* (finalized block height passed the blockhash's `lastValidBlockHeight` and the
   signature was never recorded: nothing moved) and *unknown* (status reads failing: keep checking, never "retry").
   "Filled" needs the position's collateral above the value from the same fresh read the transaction was built from,
   read at or after the transaction's slot; "closed" needs the request account seen and then gone (or gone on two
   reads at or after that slot), so a lagging node cannot produce a false "returned".
7. Idempotency: right after the signed bytes are verified, and before broadcasting, a per-position record
   (`lg:pending-add:v1:<position>` in `localStorage`) is written; while it exists the sheet shows that request's
   status and does not build a new one, also after a reload or in another tab. It is removed on a terminal state.
   There is no cancel: the program's `closePositionRequest` requires the keeper's signature (IDL), so a stuck request
   can only be executed or closed by Jupiter's keeper; the sheet links the request account on Solscan and jup.ag/perps.

`/api/rpc` forwards `simulateTransaction` / `sendTransaction` only for transactions that pass the same structural
allow-list, so the endpoint cannot relay anything else. In front of that allow-list (`lib/rpc/edgeGuard.ts`):
Origin (or Referer) must be this site: the legacy production host and the `NEXT_PUBLIC_SITE_URL` origin with its
`www` twin (`lib/site.mjs`), this project's `*.vercel.app` previews, the deployment's own
`VERCEL_*` hosts, `localhost` / `127.0.0.1`, plus optional `RPC_ALLOWED_ORIGINS`; a per-IP token bucket of 60 requests
burst refilled at 2/s (≈120 reads/min; simulate/send cost 5), kept in memory per Edge instance (instances do not
share it, so it bounds abuse rather than enforcing an exact global quota); a 64 KB body cap checked on
`content-length` and while streaming; account reads must use base64 and known config keys. No response header or
error body names the upstream (a provider echoing its URL or key is redacted).

Privacy and headers: no keys, accounts or custody; the app reads, and the one write (add collateral) is signed in your
own wallet. The watchlist and the own-RPC URL are stored only in this browser, but reading positions necessarily sends
the wallet addresses to the RPC (ours or yours) and to the Jupiter / Phoenix APIs, and opening `/w/<address>` puts the
address in this site's request logs. Every page carries a Content-Security-Policy (`lib/security/csp.mjs`): no
third-party scripts, no framing; `connect-src` lists our API, Jupiter, Phoenix, the snapshot host and the public RPC,
plus `https:` because your own RPC can be any https endpoint. Parity: our builder reproduces 3 mainnet
`createIncreasePositionMarketRequest` (size 0) instructions byte for byte and the full messages of the 3 spike
transactions that simulated successfully (`packages/core/test/fixtures/sp2`; the wallets in those transactions are replaced by
synthetic keys on both sides of the comparison, see below).

### Multi-wallet cockpit

`/wallets` shows every watched wallet; `/w/<address>` adds that wallet to the watchlist and selects it.

| What | How |
|---|---|
| Watchlist | Unlimited, `localStorage` only (`lg:watchlist:v1`): add many at once (paste), rename, colour, group, remove. |
| Jupiter reads | One `getMultipleAccounts` per 7 wallets: the 6 custodies + 7 × 12 position PDAs = 90 accounts (limit 100). Each call is decoded per wallet with the same code as a single-wallet read; a failed call falls back to `perps-api.jup.ag` per wallet. |
| Phoenix reads | Trader state for every wallet, then hourly funding (every 5 min), through one queue: at most 1 request/s, the whole queue waits on HTTP 429 (`retry-after` or exponential backoff), identical requests deduplicated. |
| Loading | Per wallet: queued → loading → ready; a wallet shows its Jupiter rows while Phoenix is still queued; errors and stale data are shown per wallet with a retry. |
| Totals, slider, alerts | Built from one merged list (position ids scoped by wallet), so the all-wallets totals are the sum of the per-wallet views (tested, and checked live on 9 wallets). The slider evaluates every wallet's positions in that market: which dies first and at what price. One alert covers every wallet; each wallet block also has its own. |

Access levels:

- **Active**: the account your wallet extension exposes to the site now. Can sign.
- **Mine**: an account the wallet adapter exposed in this browser at least once (connect or account switch), remembered in
  `localStorage`. No message signing: the connection is the proof. Acting on it shows "Switch to <label> in <extension>";
  the step continues by itself when the extension reports that account, keeping the entered amount and the simulation.
- **Watch-only**: a pasted address. Preview and simulation only; "Connect to act".

Signing is only ever offered for positions owned by the active account; the guard and simulation gate above are unchanged.
The wallet adapter holds one extension connection at a time, so several extensions are supported as a switch (the
"Live connection" bar disconnects one and connects the other), not as simultaneous connections.

### Your own RPC

Header → RPC: paste an `https://` URL (no `user:pass@`), test it (latency, and whether it accepts a 90-account batched
read: some free plans cap it at 10), save. It is stored only in this browser (`lg:rpc:v1`), never sent to our server,
never logged, and only its host is ever displayed. Position reads, the add-collateral simulation and the sending of the
active wallet's own transaction then go straight from the browser to it; when it fails, reads fall back to `/api/rpc`
and the RPC button says "fallback".

### Alerts

- **Tiers** (both channels, `lib/alerts/tiers.ts`, [docs/alerts.md](docs/alerts.md)): Watch at the line, Danger at
  half, Imminent at a quarter, then Liquidated; each once per crossing, Imminent again when the distance halves, same
  tier again after 30 min at the earliest, one "Back above" line. The line is your own % or, empty / `auto`, each
  protocol's default (perps and Jupiter Lend 10 %, Kamino and marginfi 12 %), chosen from our liquidation race data.
- **In-tab** (no setup): leave the % on Auto or pick one and turn it on; one notification per tier crossing (with 0.5 pp hysteresis), banner
  fallback when notifications are blocked. Works only while the tab is open and visible (hidden tabs are paused); returning to the tab re-checks at once.
- **Telegram** (optional, off unless configured): the site shows "Subscribe in Telegram" →
  `t.me/<bot>?start=<wallet>_<bps>` (`_a` = default lines); `/api/telegram` stores the subscription in Upstash Redis (3 wallets per chat, 300
  total); `.github/workflows/alerts.yml` calls `/api/alerts/run` every 5 min (GitHub runs it every 5–15 min), which
  sends one message per wallet per check (mark / liq. price / distance, a network-busy hint for Kamino and marginfi),
  at most 6 per chat per hour (12 with Imminent). `/status`, `/threshold <%|auto>` and `/stop` in the chat. Borrow positions
  (Kamino, marginfi, Jupiter Lend) are read on the server's RPC by the same reader as the cockpit and alert by their
  SOL move to the threshold, by their health buffer when no SOL move liquidates them, or as "at or past its
  liquidation price" once past the protocol's threshold; the message says which.
  A "below" alert ends with a link back to the site (`/w/<wallet>?pos=<position>&act=add`): the cockpit scrolls to that
  position, highlights it and, for a Jupiter position that can take collateral, shows a button for the add-collateral
  preview. The link itself never opens, builds or signs anything; query strings are not sent to analytics.

## Design

Dark by default with a light theme (toggle in the header, stored in the browser), tokens in `app/globals.css`, one small
component layer in `components/ui/` (no UI kit, no chart library: charts are hand-written SVG drawn 1:1 in CSS px).
Risk is always colour + icon + text: Safe (≥ 10% from liquidation), Watch (5–10%), Danger (< 5%), Liquidated. Motion
follows `prefers-reduced-motion` and the "Reduce motion" switch in the header (stored in the browser; every effect has
a static fallback). The what-if chart is itself the slider (a native range input stretched over it), so keyboard and
screen readers get a real slider.

The cockpit (`/w/<address>`, `/wallets`) is a board of cards ("Waterline" redesign, steps 1–2 of
[`docs/design/2026-12-08-redesign/SPEC.md`](docs/design/2026-12-08-redesign/SPEC.md)): three role presets (Perps trader /
Borrower / Everything) deal a ready set of cards, and the chosen role is kept in this browser
(`localStorage["lg:layout:v1"]`). Every card has the same shell: header, risk rail, a provenance line saying how its
number is made, and loading / empty / error / stale states. "Borrow positions" (per-wallet lending positions) is shown
as planned: nothing reads them yet, so it shows no numbers. Reordering, resizing and hiding cards is not built yet. On phones a preset starts with fewer cards; the rest are in a
"More cards" list under the board.

Navigation between the home page, the cockpit and the map runs as a view transition where the browser supports it (the
map card is one shared element across the three; plain `document.startViewTransition` around the navigation, stable
React, no framework flag); back / forward, other browsers and reduced motion get a plain page change. Opening
`/w/<address>` shows that wallet without adding it to the watchlist: "Add to watchlist" does that. The
home page tells the product in one scroll: the scroll position is a SOL price, and the counters show what the real
snapshot says that move liquidates (`lib/story/sweep.ts`, checked against the snapshot in `test/sweep.test.ts`). Its
headlines use Instrument Serif, self-hosted by `next/font` and loaded on that page only.
In-tab alerts are checked by the cockpit itself for all wallets and for each wallet at once, so they do not depend on
the selected wallet or on which cards are on the board. Frame, request-rate and contrast measurements: [`MEASUREMENTS.md`](docs/design/2026-12-08-redesign/MEASUREMENTS.md).

Screenshots (dark and light, desktop 1440 and mobile 375) are in [`docs/screenshots`](docs/screenshots). To retake them
and run the visual smoke check (uses your installed Chrome through `playwright-core`; it stops at the simulation result
and never signs):

```bash
npm run build && npm run start -- --port 3200
npm run screenshots -- --label after            # add --theme light for the light theme; --multi a,b,... adds wallets
```

`/design/board` is the card board with synthetic positions (used for the `waterline-step2-*` screenshots,
`scripts/waterline-screenshots.mjs`, and for the re-deal frame measurement, `scripts/measure-redeal.mjs`). It answers
404 unless the server runs with `DESIGN_PREVIEW=1`.

## Run locally

```bash
npm ci
npm run dev          # http://localhost:3000
npm test             # vitest: formulas vs fixtures, what-if, tx parity + guard, proxy allow-list, alerts, map, multi-wallet
npm run build
```

No environment variables are required. Optional (see `.env.example`):

| Name | Where | Purpose |
|---|---|---|
| `SOLANA_RPC_URL` | server env / GitHub secret | A separate RPC endpoint for `/api/rpc` and the collector. Server-side only; never exposed to the browser or logs. Default: `https://api.mainnet-beta.solana.com`. |
| `NEXT_PUBLIC_SITE_URL` | build env | The site's canonical origin (e.g. `https://kroklabs.com`): page metadata and link-card URLs, Telegram alert links, and an accepted origin for `/api/rpc` and `/api/feedback` (the legacy `solana-liquidation-guard.vercel.app` stays accepted). Default: the legacy host. One place: `lib/site.mjs`. |
| `REDIRECT_OLD_HOST_TO` | build env (optional, off) | An https origin; when set, page requests to `solana-liquidation-guard.vercel.app` get a 308 to it with path and query kept. `/api/*` and preview hosts are never redirected. |
| `RPC_ALLOWED_ORIGINS` | server env (optional) | Extra comma-separated origins allowed to call `/api/rpc` (e.g. a custom domain). |
| `NEXT_PUBLIC_DATA_BASE_URL` | build env | Where the market-map snapshot is read from. Default: this repo's `data` branch on raw.githubusercontent.com; the copy in `public/data` is the fallback. |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `CRON_SECRET`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | server env | Telegram alerts. All five or the feature stays off (routes answer 404). |
| `NEXT_PUBLIC_TELEGRAM_BOT` | build env | Bot username for the subscribe link (hidden when empty). |
| `WAITLIST_REDIS_REST_URL`, `WAITLIST_REDIS_REST_TOKEN` | server env (recommended for the waitlist) | Enable the Pro alerts waitlist (`/api/waitlist`) on **an Upstash database of its own**, so sign-up spam can never use up the Telegram alerts' quota. Without them the waitlist falls back to `UPSTASH_REDIS_REST_URL` / `_TOKEN` (shared with alerts); with neither pair the block shows no form and the route answers 404. Limits: 5 requests per IP (IPv6: per /64) per hour, 300 per hour in total, 20,000 entries; each entry expires after 12 months. |
| `FEEDBACK_CHAT_ID` | server env (optional) | Feedback (`/api/feedback`, the floating Feedback button on every page): the Telegram chat that receives messages, sent by the bot in `TELEGRAM_BOT_TOKEN` (press Start in your bot once; get the id from @userinfobot). A copy is pushed to `feedback:v1` in the waitlist's Redis when configured (newest 500, list expires 180 days after the latest). With neither Telegram nor Redis the route answers 503 `unconfigured` and the dialog offers the bot link (`NEXT_PUBLIC_TELEGRAM_BOT`) or an e-mail to hello@kroklabs.com (`CONTACT_EMAIL`). Limits: 5 per IP (IPv6: per /64) per hour, 100 per hour in total. Plain text written to the bot is forwarded to the same chat (5 per chat per hour). |
| `PULSE_PING` | server env (optional) | `on` sends the owner one Telegram message (to `FEEDBACK_CHAT_ID`, through `TELEGRAM_BOT_TOKEN`) when the market pulse turns Hot, from the 5-min alerts run (`/api/alerts/run`; needs the alert env and its Redis for the ping state). Never sent to alert subscribers. Default off. Rules: docs/market-pulse.md. |
| `PULSE_PING_COOLDOWN_H` | server env (optional) | Hours between two owner pings (1–48, default 4); a wave at least twice as strong may ping once more after an hour. |
| `WAITLIST_SALT` | server env (optional) | Salt for the hourly per-IP rate-limit key (default: derived from the waitlist's Redis token). |
| `LENDING_RPC_URL` | GitHub secret (optional) | An RPC key used for nothing else, read only by the lending step of `snapshot.yml` when the public endpoint refuses a call. |

#### Telegram alerts setup

1. Create a bot with @BotFather; put its token in `TELEGRAM_BOT_TOKEN` and its username in `NEXT_PUBLIC_TELEGRAM_BOT`.
2. Create a free Upstash Redis database; copy its REST URL and token.
3. Pick two random secrets for `TELEGRAM_WEBHOOK_SECRET` and `CRON_SECRET`; set all of the above in Vercel and redeploy.
4. Register the webhook once:
   `curl "https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://<app>/api/telegram&secret_token=<TELEGRAM_WEBHOOK_SECRET>"`.
5. In GitHub: repository variable `ALERTS_URL = https://<app>/api/alerts/run` and secret `CRON_SECRET`.

Other scripts:

- `npm run snapshot -- --out public/data --no-history` — rebuild the market map locally (keyless; ~20 s).
- `npm run lending-snapshot -- --out public/data [--survey]` — rebuild the lending levels (keyless; ~20 s, 12 calls;
  `--if-older-than <minutes>` makes it a no-op while the file is younger, as `snapshot.yml` runs it).
- `npx tsx scripts/lending-parity.ts [--n 12]` — compare the lending decoders with Kamino's API, marginfi's program
  (simulated `pulse_health`) and Jupiter Lend's API; `npx tsx scripts/record-lending-fixtures.ts` re-records the fixtures
  from mid-ranked borrowers, de-identified (see the parity section of the lending doc).
- `node scripts/radar-screenshots.mjs --base http://localhost:3200` — screenshots of `/map/SOL` (Both / Lending) and the link card.
- `RPC_URL=<an RPC endpoint> npx tsx scripts/verify-parity.ts jup:<wallet> phx:<wallet>` — compare the app's
  read path with the venues' APIs live (`/api/rpc` only answers pages of this site, not scripts).
- `npm run record-fixtures -- <wallet>...` — record new Jupiter test fixtures (saved as `packages/core/test/fixtures/jupiter/wallet-NN.json`
  under a synthetic owner, never the real wallet).
- `npx tsx scripts/scrub-fixtures.ts sp2|phoenix <files>` — replace the wallets in re-recorded transaction / Phoenix
  fixtures with synthetic keys.

Test data holds no real wallet address: fixtures, tests, scripts and docs use synthetic keys (`test/synthetic.ts`,
derived from a fixed label; accounts derived from a wallet, such as position PDAs and ATAs, are re-derived from it), and
`test/noRealWallets.test.ts` fails on any address that is neither one of those nor a protocol account listed in
`test/known-accounts.json`.

## Architecture

```
Browser ──▶ /api/rpc (Edge, allow-listed read methods + simulate/send of the add-collateral tx only) ──▶ SOLANA_RPC_URL → public RPC
        ──▶ your own RPC, when saved in this browser (reads, simulate, send), /api/rpc on failure
        ──▶ wallet adapter (Solflare/Phantom): public key; signs only the reviewed add-collateral tx
        ──▶ perps-api.jup.ag (mark prices; fallback positions)       ──▶ perp-api.phoenix.trade (trader state, funding)
        ──▶ raw.githubusercontent.com/<repo>/data/*.json  (market map; bundled /data copy as fallback)

GitHub Actions snapshot.yml (scheduled ~10 min, best effort) ──▶ scripts/snapshot.ts ──▶ commits map-SOL/BTC/ETH.json + index.json to `data`
                             └─ same run, when lending-SOL.json is > ~3 h old ──▶ scripts/lending-snapshot.ts ──▶ lending-SOL.json
                                (the only writer of `data`; lending.yml only requests a forced refresh)
GitHub Actions alerts.yml (every 5 min, optional) ──▶ /api/alerts/run ──▶ Upstash Redis + Telegram Bot API
```

The `data` branch has its own `vercel.json` with deployments disabled, and `main`'s `vercel.json` disables deployments for
that branch too, so snapshot commits never trigger a build.

```
app/            pages (home, /wallets + /w/[address] combined cockpit, /map/[symbol]); api/rpc, api/telegram, api/alerts/run
components/     wallet/, cockpit/, map/, whatif/, collateral/, alerts/, watchlist/, settings/; ui/ = design system (tokens in app/globals.css)
packages/core/  @kroklabs/core, the MIT open core (mirrored to github.com/tubloko/kroklabs-core, published to npm; its own README and docs/):
                risk-core/ (liquidation math, liqCost, what-if), map/ (map schema + queries), jupiter/, phoenix/,
                gmtrade/, lending/, kamino/, marginfi/, hyperliquid/ decoders; tx/ + kamino/ + marginfi/ +
                hyperliquid/act/ builders, structural allow-lists, guards, signed-bytes checks; rpc/ allow-list rules
lib/jupiter/    wallet read over RPC (+ perps-api fallback), mark prices
lib/phoenix/    keyless REST client (the trader-state parser is in the core)
lib/tx/         add-collateral / reduce flows (read, simulate, send, track), pending records, post-sign status
lib/alerts/     crossing logic, Telegram webhook/worker with injected store and sender
lib/rpc/        JSON-RPC client (own RPC first, /api/rpc fallback) and the edge gate of /api/rpc (origin, rate limits)
lib/multi/      multi-wallet: batched Jupiter reads, Phoenix rate queue, loader, merged model
lib/watchlist/  watchlist storage, access levels (active / mine / watch); lib/settings/ own-RPC setting
lib/data/       lending schema, aggregation, fetch, freshness
lib/lending/    lending aggregation (levels), labels, RPC io, loader, rows; lib/kamino/, lib/marginfi/: action flows
lib/og/         link-card model + snapshot read; lib/waitlist/ Pro alerts waitlist (validation, rate limit, Upstash)
scripts/        snapshot collector, parity check, fixture recorder
test/           vitest (app); the core's tests and recorded fixtures are in packages/core/test
```

## Built during the hackathon vs reused

| Reused (from our own earlier work) | What exactly |
|---|---|
| Research notes and probes (written before this repo) | Jupiter Perps account layouts and offsets, the liquidation-price formula and its two corrections, the borrow-rate (jump-rate) meaning of the custody fields, PDA seeds, the Phoenix trader-state margin block and how its liquidation price compares with Hawkeye. These are facts we had measured; the code here is written for this repo. |
| Small decoding/math modules from those probes | Ported into `lib/jupiter/*`, `packages/core/src/risk-core/*` and `lib/phoenix/client.ts` (rewritten to run in the browser without Node `Buffer`). |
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

The open core (`packages/core`, `@kroklabs/core`) is MIT, with its own [LICENSE](packages/core/LICENSE), and public at
https://github.com/tubloko/kroklabs-core. This app repository is private; its [LICENSE](LICENSE) file is unchanged (MIT):
code published while the repository was public stays under it, and the licence of later app code is the owner's decision.

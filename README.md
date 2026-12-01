# Liquidation Guard

A read-only risk cockpit for Solana perps traders. Paste a wallet (or connect Solflare / Phantom, public key only) and see
every **Jupiter Perps** and **Phoenix** position in one table: exact liquidation price, distance from the mark, PnL, and
what holding the position costs per hour. A market **liquidation map** shows where every open Jupiter Perps position on
SOL, BTC and ETH gets liquidated, rebuilt from chain every 10 minutes.

No keys, no accounts, nothing to sign.

> Status: work in progress for the Solana perps hackathon (December 2026). The what-if price slider, alerts and the
> add-collateral action are next.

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

## Run locally

```bash
npm ci
npm run dev          # http://localhost:3000
npm test             # vitest: formulas vs recorded fixtures, proxy allow-list, map aggregation
npm run build
```

No environment variables are required. Optional (see `.env.example`):

| Name | Where | Purpose |
|---|---|---|
| `SOLANA_RPC_URL` | server env / GitHub secret | A separate RPC endpoint for `/api/rpc` and the collector. Server-side only; never exposed to the browser or logs. Default: `https://api.mainnet-beta.solana.com`. |
| `NEXT_PUBLIC_DATA_BASE_URL` | build env | Where the market-map snapshot is read from. Default: this repo's `data` branch on raw.githubusercontent.com; the copy in `public/data` is the fallback. |

Other scripts:

- `npm run snapshot -- --out public/data --no-history` — rebuild the market map locally (keyless; ~20 s).
- `RPC_URL=http://localhost:3000/api/rpc npx tsx scripts/verify-parity.ts jup:<wallet> phx:<wallet>` — compare the app's
  read path with the venues' APIs live.
- `npm run record-fixtures -- <wallet>...` — record new Jupiter test fixtures.

## Architecture

```
Browser ──▶ /api/rpc (Edge, allow-listed read methods: getMultipleAccounts, getAccountInfo, …) ──▶ SOLANA_RPC_URL → public RPC
        ──▶ perps-api.jup.ag (mark prices; fallback positions)       ──▶ perp-api.phoenix.trade (trader state, funding)
        ──▶ raw.githubusercontent.com/<repo>/data/*.json  (market map; bundled /data copy as fallback)

GitHub Actions snapshot.yml (every 10 min) ──▶ scripts/snapshot.ts ──▶ commits map-SOL/BTC/ETH.json + index.json to `data`
```

The `data` branch has its own `vercel.json` with deployments disabled, and `main`'s `vercel.json` disables deployments for
that branch too, so snapshot commits never trigger a build.

```
app/            pages (home, /w/[address] cockpit, /map/[symbol]) and api/rpc
components/     wallet/, cockpit/, map/ (feature components; ui/ is reserved for the design system)
lib/risk-core/  pure math: jupiterMath, jupiterCarry, phoenixMath, unify, carryWindow, types
lib/jupiter/    constants, byte decoders, PDAs, wallet read, prices
lib/phoenix/    keyless REST client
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
- Read-only. Nothing here is financial advice.

## License

MIT, see [LICENSE](LICENSE).

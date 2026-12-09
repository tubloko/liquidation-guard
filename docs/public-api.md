# Public levels API (v0) and usage counts

2026-12-09, branch `feat/metrics-api`. Two growth/validation pieces, not live until a release merges them:

1. **Public levels API v0**: free, documented JSON of the aggregated liquidation levels the map already publishes
   (B2B demand test: a free endpoint plus a "commercial access" contact). User-facing docs: `/developers`
   (`app/developers/page.tsx`, linked from the footer as "API").
2. **Usage counts**: anonymous server-side counters (page views by section, action steps per venue, distinct wallets
   viewed per day / week as HyperLogLogs of a weekly-salted HMAC) and an owner-only `GET /api/stats`.

Code: `lib/publicApi/levels.ts` (schema), `lib/publicApi/serve.ts` (limit), `app/api/v0/levels/*/[market]/route.ts`;
`lib/metrics/shared.ts` (allow-list), `lib/metrics/metrics.ts` (handler, stats, store), `lib/metrics/client.ts`
(beacon), `app/api/m/route.ts`, `app/api/stats/route.ts`. Tests: `test/publicApi.test.ts`, `test/metrics.test.ts`.

## Levels API

| Endpoint | Data | Snapshot cadence | Cache-Control |
|---|---|---|---|
| `GET /api/v0/levels/perps/sol` (also `btc`, `eth`) | Jupiter Perps: open position size (USD) and count liquidated at each price bucket, longs and shorts | ~10 min (`snapshot.yml`) | `public, max-age=60, s-maxage=300, stale-while-revalidate=600` |
| `GET /api/v0/levels/lending/sol` | Kamino main market + marginfi main group + Jupiter Lend: borrower debt (USD) and count liquidated if SOL falls / rises to each bucket, with per-protocol summaries | ~3 h (rides on `snapshot.yml`) | `public, max-age=300, s-maxage=1800, stale-while-revalidate=3600` |

Both: `OPTIONS` preflight (204), `access-control-allow-origin: *`, `x-robots-tag: noindex`. Source: the collector's
`data` branch, else the copy bundled with the deployment, whichever is newer (`lib/og/snapshot.ts` `newest`).

**Aggregates only.** Buckets, sums and counts. No wallet, position, obligation or account address (the snapshots hold
none; `test/publicApi.test.ts` checks the JSON for base58 strings).

**Jupiter licence.** No Jupiter API content is re-served: the perps buckets come from on-chain position accounts, and
the snapshot's reference price (`mark`, from Jupiter's market-stats API) is deliberately left out of the answer, so the
perps answer has no price feed. The lending `referencePrice` is the protocols' own on-chain oracle / reserve price.
Attribution strings carry "Powered by Jupiter".

**Errors** (`cache-control: no-store`): `404` unknown market, `429` over the limit (with `retry-after`), `503`
snapshot unavailable. Body: `{ "version": "v0", "error": "...", "docs": "/developers" }`.

**Limit.** About 30 requests a minute per network (token bucket 30 burst, 0.5/s; per server instance, keyed by
sha256(per-instance random salt + IP, IPv6 per /64)). CDN-cached answers never reach it.

**Stability.** `version: "v0"`: fields may be added; a breaking change gets a new path (`/api/v1/…`).

### Perps schema

| Field | Meaning |
|---|---|
| `version`, `dataset`, `market` | `"v0"`, `"perps-liquidation-levels"`, `"SOL"` / `"BTC"` / `"ETH"` |
| `asOf`, `ageSeconds`, `freshness` | snapshot time (ISO), its age at answer time, `fresh` / `stale` (> 30 min) / `expired` (> 6 h) |
| `slot`, `scannedAccounts` | Solana slot of the read, position accounts read |
| `grid` | `start`, `step` (USD) and the number of `buckets` on the grid (±50% around the price at snapshot time) |
| `buckets[]` | non-empty buckets only, lowest first: `from`, `to` (USD), `long` / `short`: `{ usd, positions }` (position size) |
| `outsideGrid` | `below` / `above` the grid: `{ long, short }` |
| `totals` | `long` / `short`: `{ usd, positions, collateralUsd }` |
| `source`, `attribution`, `terms`, `docs` | provenance text, attribution string, terms, docs path |

### Lending schema

As perps, with: `freshness` stale > 4 h / expired > 24 h, measured from the oldest protocol part; `referencePrice`,
`minDebtUsd`; buckets and totals use `solFalls` / `solRises`: `{ debtUsd, borrowers }` (the borrower's whole debt);
`protocols.<kamino|marginfi|jlend>`: `name`, `asOf`, `referencePrice`, `scannedAccounts`, `totals`,
`liquidatableNow`, `noSolTrigger`, `partlySol` (not in the buckets), `stale` (the latest read of that protocol failed).

### Sample responses (local `next start`, 2026-12-09)

Headers (`curl -D -`):

```
GET /api/v0/levels/perps/sol   → 200, content-type: application/json, access-control-allow-origin: *,
                                  cache-control: public, max-age=60, s-maxage=300, stale-while-revalidate=600
GET /api/v0/levels/lending/sol → 200, access-control-allow-origin: *,
                                  cache-control: public, max-age=300, s-maxage=1800, stale-while-revalidate=3600
OPTIONS /api/v0/levels/perps/sol → 204, access-control-allow-methods: GET, OPTIONS, access-control-max-age: 86400
GET /api/v0/levels/perps/doge  → 404 {"version":"v0","error":"unknown market; use one of: sol, btc, eth","docs":"/developers"}
```

`GET /api/v0/levels/perps/sol` (25.3 kB; 2 of 267 buckets shown; read from the live `data` branch):

```json
{
  "version": "v0",
  "dataset": "perps-liquidation-levels",
  "market": "SOL",
  "asOf": "2026-12-09T19:53:25.530Z",
  "ageSeconds": 225,
  "freshness": "fresh",
  "slot": 479521263,
  "unit": "USD",
  "grid": { "start": 30.6, "step": 0.2, "buckets": 308 },
  "buckets": [
    {
      "from": 39.4,
      "to": 39.6,
      "long": { "usd": 3633963, "positions": 10 },
      "short": { "usd": 0, "positions": 0 }
    },
    {
      "from": 59.2,
      "to": 59.4,
      "long": { "usd": 1659890, "positions": 7 },
      "short": { "usd": 0, "positions": 0 }
    }
  ],
  "outsideGrid": {
    "below": {
      "long": { "usd": 2807984, "positions": 264 },
      "short": { "usd": 0, "positions": 0 }
    },
    "above": {
      "long": { "usd": 0, "positions": 0 },
      "short": { "usd": 610419, "positions": 229 }
    }
  },
  "totals": {
    "long": { "usd": 28177561, "positions": 2200, "collateralUsd": 12745183 },
    "short": { "usd": 6560637, "positions": 654, "collateralUsd": 1006223 }
  },
  "scannedAccounts": 586086,
  "source": { "venue": "Jupiter Perpetuals", "data": "Every open position account of the Jupiter Perps program on Solana, read from chain", "method": "Exact liquidation price per position (size / max leverage + close fee + borrow fee to now), summed into price buckets; position size in USD" },
  "attribution": "Data: Krok Labs · Jupiter Perps positions read from Solana · Powered by Jupiter",
  "terms": "Free, best effort, no uptime promise. Attribution required: \"Data: Krok Labs\". Commercial access, higher limits or per-wallet data: hello@kroklabs.com.",
  "docs": "/developers"
}
```

`GET /api/v0/levels/lending/sol` (27.5 kB; 2 of 235 buckets and one protocol shown). Note `freshness: "expired"`:
on 2026-12-09 the `data` branch had no `lending-SOL.json` (HTTP 404), so the answer came from the copy bundled with
the build (2026-12-04). It will be fresh once the lending collector writes to `data` from `main`.

```json
{
  "version": "v0",
  "dataset": "lending-liquidation-levels",
  "market": "SOL",
  "asOf": "2026-12-04T12:21:52.227Z",
  "ageSeconds": 459319,
  "freshness": "expired",
  "unit": "USD",
  "referencePrice": 66.6638717416887,
  "minDebtUsd": 1,
  "grid": { "start": 33.2, "step": 0.2, "buckets": 334 },
  "buckets": [
    {
      "from": 48.6,
      "to": 48.8,
      "solFalls": { "debtUsd": 28015149, "borrowers": 96 },
      "solRises": { "debtUsd": 0, "borrowers": 0 }
    },
    {
      "from": 54,
      "to": 54.2,
      "solFalls": { "debtUsd": 37052533, "borrowers": 73 },
      "solRises": { "debtUsd": 0, "borrowers": 0 }
    }
  ],
  "outsideGrid": {
    "below": {
      "solFalls": { "debtUsd": 27927401, "borrowers": 7028 },
      "solRises": { "debtUsd": 0, "borrowers": 0 }
    },
    "above": {
      "solFalls": { "debtUsd": 0, "borrowers": 0 },
      "solRises": { "debtUsd": 1429103, "borrowers": 2572 }
    }
  },
  "totals": {
    "solFalls": { "debtUsd": 301921265, "borrowers": 22329, "collateralUsd": 579382377 },
    "solRises": { "debtUsd": 2118899, "borrowers": 2723, "collateralUsd": 6519189 }
  },
  "protocols": {
    "kamino": {
      "name": "Kamino (main market)",
      "asOf": "2026-12-04T12:21:52.227Z",
      "referencePrice": 66.6638717416887,
      "scannedAccounts": 50407,
      "totals": {
        "solFalls": { "debtUsd": 155614242, "borrowers": 12161, "collateralUsd": 312856241 },
        "solRises": { "debtUsd": 1673012, "borrowers": 1053, "collateralUsd": 4791260 }
      },
      "liquidatableNow": { "debtUsd": 0, "borrowers": 0 },
      "noSolTrigger": { "debtUsd": 156546440, "borrowers": 11531 },
      "partlySol": { "debtUsd": 879288, "borrowers": 58 },
      "stale": false
    },
    "…": "marginfi and jlend: same shape"
  },
  "source": {
    "venues": [
      "Kamino (main market)",
      "marginfi",
      "Jupiter Lend"
    ],
    "data": "Every borrower account of these protocols on Solana, read from chain, valued at the protocols' own on-chain prices",
    "method": "SOL price at which each borrower reaches the protocol's liquidation threshold, all else equal; the borrower's whole debt summed into price buckets"
  },
  "attribution": "Data: Krok Labs · Kamino, marginfi and Jupiter Lend accounts read from Solana · Powered by Jupiter",
  "terms": "Free, best effort, no uptime promise. Attribution required: \"Data: Krok Labs\". Commercial access, higher limits or per-wallet data: hello@kroklabs.com.",
  "docs": "/developers"
}
```

## Usage counts

### Beacon: `POST /api/m`

Sent by `lib/metrics/client.ts` (fetch, `keepalive`, `credentials: "omit"`), never when the browser has Do Not Track
or Global Privacy Control on. Allow-listed bodies only (`lib/metrics/shared.ts`):

| Body | Sent when |
|---|---|
| `{ "e": "pv", "r": "/w" }` | each route change (`components/SiteAnalytics.tsx`); `r` ∈ `/`, `/w`, `/wallets`, `/map`, `/method`, `/privacy`, `/developers`, `other` |
| `{ "e": "act", "n": "kamino.simulate" }` | `<venue>.<step>`, venue ∈ jupiter, kamino, marginfi; step: `preview` (sheet opened), `simulate` (simulation finished), `sign` (signed bytes verified, sent). Wired: Jupiter add collateral, Kamino; marginfi names are allow-listed for the marginfi flow |
| `{ "e": "wallets", "w": [{ "a": "<address>", "v": ["jupiter", "kamino"] }] }` | 5 s after the cockpit's reads settle: each wallet shown and the venues it has positions on (jupiter, phoenix, gmtrade, kamino, marginfi, jlend); each address + venue set once per page load; ≤ 20 per beacon |

Order in the route: origin (same list as `/api/rpc`) → 403; DNT / Sec-GPC → 204, nothing counted; metrics off → 204
(`x-metrics: off`); per-instance token bucket → 429; 4 KB cap → 413; JSON / allow-list → 400; Redis windows: 120 per
network per hour → 429, 1,500 per hour in all → 503; counted → 204.

Stored (Redis, every key expires after 70 days): `m:v1:d:<day>` hash (`pv:<bucket>`, `act:<venue>.<step>`);
`m:v1:hd:<day>`, `m:v1:hw:<ISO week>[:<venue>]` HyperLogLogs of `HMAC-SHA256(week salt, address)` (128 bits);
`m:v1:salt:<ISO week>` (random 32 bytes, SET NX, expires after 9 days); hourly counters keyed by
sha256(week salt + IP). A HyperLogLog keeps register maxima, not members; the address is never stored or logged, and the
salt is gone a few days after its week, so weeks cannot be joined. Cost: 6–20 Redis commands per beacon (pipelined, two round trips); worst case
under abuse is bounded by the global window (1,500/h).

Local check (`next start` against an in-memory Upstash REST emulator, 2026-12-09):

```
pv /w: 204 · pv /map: 204 · pv /developers: 204 · act kamino.preview: 204 · act jupiter.simulate: 204
wallets x2: 204 · same wallet again: 204 · unknown event: 400 · full path as bucket: 400
DNT: 1: 204 (not counted) · Sec-GPC: 1: 204 (not counted) · bad origin: 403
raw address lines in the store's command log: 0
```

### Owner stats: `GET /api/stats`

`Authorization: Bearer <STATS_TOKEN>` (≥ 24 characters, constant-time compare). No token configured → 404; wrong or
missing bearer → 401 (429 after 10 wrong tries per network); storage off → 503. `cache-control: no-store`.
Example: `curl -H "authorization: Bearer $STATS_TOKEN" https://<site>/api/stats`.

Sample (local, after the beacons above; `lastWeek` and `weeks` abbreviated):

```json
{
  "version": 1,
  "generatedAt": "2026-12-09T19:57:10.288Z",
  "note": "UTC, ISO weeks (Monday start). Wallet counts are HyperLogLog estimates (about 1% error), unique per day or week; a week's salt is not shared with any other week.",
  "thisWeek": {
    "week": "2026-W50",
    "from": "2026-12-07",
    "to": "2026-12-13",
    "partial": true,
    "walletsViewed": 2,
    "walletsByVenue": { "jupiter": 2, "phoenix": 0, "gmtrade": 0, "kamino": 1, "marginfi": 0, "jlend": 0 },
    "pageViews": {
      "total": 3,
      "byRoute": { "/": 0, "/w": 1, "/wallets": 0, "/map": 1, "/method": 0, "/privacy": 0, "/developers": 1, "other": 0 }
    },
    "actions": {
      "jupiter": { "preview": 0, "simulate": 1, "sign": 0 },
      "kamino": { "preview": 1, "simulate": 0, "sign": 0 },
      "marginfi": { "preview": 0, "simulate": 0, "sign": 0 }
    },
    "days": [
      { "date": "2026-12-07", "walletsViewed": 0, "pageViews": 0 },
      { "date": "2026-12-08", "walletsViewed": 0, "pageViews": 0 },
      { "date": "2026-12-09", "walletsViewed": 2, "pageViews": 3 }
    ]
  },
  "lastWeek": "(same shape as thisWeek)",
  "weeks": "(8 entries, oldest first: thisWeek without days)",
  "alertSubscribers": { "subscriptions": 3, "chats": 2 },
  "waitlist": { "entries": 1 },
  "gate": {
    "by": "2027-01-31",
    "weeklyActiveWallets": { "target": 100, "lastWeek": 0, "thisWeek": 2 },
    "alertChats": { "target": 50, "now": 2 }
  }
}
```

`alertSubscribers` reads the Telegram alerts' set (`UPSTASH_REDIS_REST_*`, `SMEMBERS subs`); `waitlist` the Pro
waitlist index (`ZCARD`). `gate` mirrors the stage-1 gate of the business-model research (≥ 100 weekly active wallets
and ≥ 50 alert subscribers by 2027-01-31); "weekly active wallets" here means distinct wallets the cockpit showed.

### Env vars

| Name | Needed for | Notes |
|---|---|---|
| `METRICS_REDIS_REST_URL`, `METRICS_REDIS_REST_TOKEN` | counters | an Upstash database of its own (recommended). Without them: the waitlist's own `WAITLIST_REDIS_REST_*`; never the alerts' `UPSTASH_REDIS_REST_*` by default, because on the free plan (500K commands/month, one database) beacon traffic could starve the alerts. None set: metrics off (beacon 204, nothing counted). Expected load at the stage-1 gate (~100 wallets/week): a few thousand beacons a month, roughly 50–100K commands |
| `STATS_TOKEN` | `/api/stats` | ≥ 24 random characters (`openssl rand -hex 24`) |
| `UPSTASH_REDIS_REST_URL`, `_TOKEN` | subscriber count in the stats | already set for the Telegram alerts |

The levels API needs no env var.

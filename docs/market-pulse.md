# Market pulse: header chip and owner ping

2026-12-10, branch `feat/market-pulse`. Owner's ask: see the state of the market on the site all the time, so that a
burst of liquidations says "time to comment and post". Two parts:

1. **Chip** "Market Calm / Active / Hot" (`components/pulse/PulseChip.tsx`): in the header on every page from 768 px
   up; on phones on `/map/<M>` and the landing page only. Click → panel (`PulsePanel.tsx`, its own lazy chunk): the
   reason line, per market the 1 h / 24 h move and the size liquidated in the last hour, the usual hour, the nearest
   big wall, links to the lead market's map, a replay of the last 1–2 h and the Latest liquidations strip. Hidden when
   the pulse has no level (no data). The cockpit is unchanged.
2. **Owner ping** (`lib/pulse/ping.ts`): one Telegram message to `FEEDBACK_CHAT_ID` when the level turns Hot, from the
   5-min alerts run. Off unless `PULSE_PING=on`. Never sent to alert subscribers.

Code: `lib/pulse/series.ts` (10-min liquidation totals), `lib/pulse/model.ts` (levels, reason), `lib/pulse/links.ts`,
`lib/pulse/load.ts` (server reads), `lib/pulse/ping.ts`, `app/api/pulse/route.ts`, `scripts/liq-feed.ts` (writes the
series), `scripts/pulse-dry-run.ts`, `scripts/pulse-screenshots.mjs`. Tests: `test/pulse.test.ts`, chip contrast in
`test/contrast.test.ts`.

## Reuse check

| Candidate | Covers | Verdict |
|---|---|---|
| `liquidations/recent.json` (our feed) | the latest events per venue | kept ≤ 60 per venue: about 2 h of Jupiter Perps on a calm day (2-h backfill 2026-12-10: 57 Jupiter + 21 GMTrade liquidations), so no 24 h total and no 7-day baseline. Used only as a fallback |
| `history/<M>-<day>.json` rows (map history) | ~10-min mark + open interest since 2026-12-01 | used for the 1 h / 24 h price move (live today) |
| `map-<M>.json` + `lib/data/walls.ts` | biggest walls | used for the nearest wall |
| Alerts worker (`/api/alerts/run`, 5-min schedule, Upstash store) and the feedback sender (`lib/feedback/feedback.ts`, owner chat, HTML with `escapeHtml`) | schedule, state, owner chat | reused; no new schedule or route for the ping |
| Third-party liquidation dashboards (Coinglass-style aggregates) | market-wide liquidations | not used: CEX-centred, paid API, and our venues are on-chain ones we already decode |

New: `liquidations/series.json`, written by the collector next to the feed: per 10-min bucket, the count and USD size
liquidated (all venues; SOL, BTC, ETH by the feed's `touches()` rule), and which venues were read for it; 8 days. Each
new event is counted before the feed's per-venue cap drops it; event ids (16 hex) are kept 8 h to count each once.
First run: seeded from the feed (a venue at its cap counts as read only from its oldest kept event). ~30 KB.

## Model and thresholds (`PULSE_T` in lib/pulse/model.ts)

| Part | Hot | Active | Evidence |
|---|---|---|---|
| Liquidated in the last hour, all venues | ≥ 3 × usual hour and ≥ $2M | ≥ 2 × usual and ≥ $1M | calm 2026-12-10 08–10Z: $1.02M and $34k in the two hours (Jupiter + GMTrade); the floors keep a single calm-day $1M hour below Hot |
| same, before a usual hour exists (< 24 fully read hours) | ≥ $3M | ≥ $1.5M | floors × 1.5 |
| per market (panel icons only) | SOL, BTC $1.5M / ETH $0.5M floors | half of those | ETH open interest is ~1/7 of SOL's (rows 2026-12-10: SOL longs $29M, ETH $3.8M) |
| Price move, any of SOL / BTC / ETH | ≥ 5% in 1 h | ≥ 2.5% in 1 h or ≥ 10% in 24 h | Binance 2025-12 → 2026-12 (docs/alerts.md): 60-min p99 SOL 3.3%, p99.9 6.4%; our rows Dec 3–10 (a crash week): 1 h ≥ 5% in 3 episodes, 24 h median 4%, p90 14% |

- **Usual hour** = median of the fully read hourly blocks of the 7 days before the last hour; **usual day** = mean
  read bucket × 144 over the 7 days before the last 24 h (shown in the API only).
- The level is the higher of the two parts, held for three readings (~30 min): a one-reading blip does not flip the
  chip back at the next run; the reason line then is the reading that set the level (`held: true`).
- Liquidation data older than 45 min is not used for "last hour" (the panel says how old it is past 30 min); price
  rows older than 40 min are not used; walls from a map older than 3 h are not shown.
- Hyperliquid: not in the feed (no market-wide liquidation list in its API), so not in the pulse.

These dollar lines rest on one calm 2-h sample and on the open-interest proxy below. Re-check them after a week of
`series.json` (run the dry run with `--series`).

## Owner ping rules (`lib/pulse/ping.ts`)

- Fires when the level is Hot, the ping is armed and 4 h (`PULSE_PING_COOLDOWN_H`) have passed since the last one.
- Disarmed after a ping; re-armed after the level has stayed below Hot for 60 min (one episode = one message).
- A bigger wave: while disarmed, one more message when severity ≥ 2 × the last ping's and ≥ 1 h after it. Severity =
  max(liquidated 1 h / its Hot line, biggest 1 h move / 5%).
- No data changes nothing; a failed send keeps the state (tried again at the next run). State: `pulse:ping:v1` in the
  alerts' Redis.
- Message (HTML, every dynamic part escaped):

```
🔥 Market: Hot · time to post            (or "· bigger wave")
$28.4M liquidated in 1 h · 15× usual · SOL −13.5% in 1 h
SOL $54.00 · nearest wall $1.2M longs at $50.74 (−3.6%)

Map: https://<site>/map/SOL
Replay: https://<site>/map/SOL/replay/2026-12-04T22/2026-12-04T2310
Card: https://<site>/map/SOL/replay/2026-12-04T22/2026-12-04T2310/opengraph-image
```

Paste the Replay URL on X: its link card is the replay card.

## Dry run (2026-12-10, `scripts/pulse-dry-run.ts`, rows of the data branch Dec 3 00:00 → Dec 10 11:00Z)

Price only (what the live data allows today):

| | |
|---|---|
| Hours | calm 111.2 · active 58.2 · hot 3.8 · no data 6.0 (rows missing Dec 7 20:00–24:00, Dec 8 14:40–16:30) |
| Ping | 4×: Dec 3 10:00 (BTC −6.0% in 1 h), **Dec 4 23:00 (SOL −7.8% in 1 h)**, Dec 5 12:40 (ETH −5.3%), Dec 5 17:30 (BTC +5.4%) |

With liquidations stood in by the open-interest proxy (Jupiter Perps open interest lost on the losing side per 10 min:
longs while the mark falls, shorts while it rises; includes voluntary closes, so it overstates liquidations):

| | |
|---|---|
| Hours | calm 91.8 · active 64.0 · hot 17.8 · no data 5.5 |
| Ping | 12× in 7.5 days, e.g. Dec 4 18:50 ($7.8M, 4.6× usual) and **Dec 4 22:50 bigger wave ($22.3M, 13× usual, SOL −14.3% in 24 h)** |

No feed backfill exists for Dec 4 (the feed starts at the release; a 6-day program scan was not run).

## Before / after release

- **Now** (live data branch: rows and maps, no feed, no series): `/api/pulse` answers with a level from price moves
  and the walls; the panel says "Liquidation totals unavailable. Level from price moves only." Checked 2026-12-10
  10:56Z against the live branch: Calm, "BTC +0.4% in 1 h". The replay link needs `history/maps/` (map history
  backfill); until then the replay page says it could not read the map history.
- **After the merge to `main`** (collector on `main`): the first feed run seeds `series.json`; liquidation totals
  show from that run, the usual hour after 24 fully read hours, the 24 h comparison after 2 days.
- Env: `PULSE_PING=on` (+ optional `PULSE_PING_COOLDOWN_H`) on the deployment; needs the alert env
  (`TELEGRAM_BOT_TOKEN`, `UPSTASH_REDIS_REST_URL/TOKEN`, `CRON_SECRET`, `TELEGRAM_WEBHOOK_SECRET`) and `FEEDBACK_CHAT_ID`.

## Cost

`GET /api/pulse`: `s-maxage=90, stale-while-revalidate=300`, 60 s in-instance memo, the public API's per-IP limit.
One computation = ~11 small reads of the data branch (series, feed, 6 row files with a 5-min cache, 3 maps). The
browser polls every 3 min while the tab is visible, one chip per width. Bundle: First Load `/` 211 → 213 kB, `/map`
131 → 133 kB, `/w` 288 → 289 kB; the panel is a separate chunk.

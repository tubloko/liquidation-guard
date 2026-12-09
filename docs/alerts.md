# Alerts v2: tiers, default lines, Telegram text

Status 2026-12-09: built on branch `feat/alerts-v2`; checked with unit tests and a local dry run of the worker
(below). Not yet run on the deployment or sent through the real bot.

## Why the lines sit before the liquidation

On Solana a liquidation lands the moment the price crosses. Our race measurements (keeper research, Sep 1 – Nov 29
2026, `research/keeper/2026-11-30-competitor-speed-solana`, `2026-12-03-jl-latency`; on 2026-12-04 our own Kamino bot
won 0 of 76 tries, each a slot late or behind the winner in the slot):

| Protocol | What decides the race | Measured |
|---|---|---|
| Kamino | winner posts its own fresh Pyth Lazer price in the liquidation's slot | 798 of 802 own posts in the same slot, most often the adjacent transaction; payload ≤ 0.25 s behind the block's newest (p90) |
| marginfi | winner pushes its own Pyth price in the same slot | 52 of 52 pushes at slot gap 0; price age at landing 0–1 s |
| Jupiter Lend | the public Chainlink transmit | 53 % of reward in the same block, 28 % next slot |
| Jupiter Perps, Phoenix, GMTrade, Hyperliquid | not measured | — |

So nothing is left after the line, and the alert must leave room for: the time until a check sees the move (Telegram:
every 5 min, up to 15 min when the scheduler runs late; tab: 20 s), the time to open the app and sign, and for Kamino and
marginfi the age of the price we read (liquidators use a fresher one).

Price moves (Binance 5-min candles, SOLUSDT / ETHUSDT / BTCUSDT, 2025-12-09 – 2026-12-09, 105,120 candles each;
secondary source, CEX not oracle). Largest move against a position within the window, by percentile of all windows:

| Window | SOL p99 / p99.9 / max | ETH p99 / p99.9 | BTC p99 / p99.9 |
|---|---|---|---|
| 5 min | 0.96 / 1.95 / 11.95 % | 0.92 / 1.93 % | 0.71 / 1.46 % |
| 15 min | 1.67 / 3.19 / 13.05 % | 1.61 / 3.33 % | 1.24 / 2.49 % |
| 30 min | 2.35 / 4.57 / 14.46 % | 2.29 / 4.65 % | 1.77 / 3.46 % |
| 60 min | 3.31 / 6.35 / 16.18 % | 3.27 / 6.49 % | 2.45 / 4.81 % |

The 2026-12-04 drop (17:00–21:00Z): SOL 64.27 → low 60.41 (−6.0 %); worst 5 / 15 / 30 / 60 min: 1.5 / 2.2 / 2.6 / 4.1 %.

## Tiers and default lines

Danger = half the watch line, Imminent = a quarter (each step: the distance halved). Danger at 5 % sits above the
1-in-1,000 30-minute move of SOL and ETH (4.6–4.7 %); Imminent at 2.5 % is about the 1-in-1,000 10-minute SOL move
(2.6 %), i.e. the next check can already be too late.

| Protocol | Watch / Danger / Imminent | Reason (also in the Alerts info popover and on /method) |
|---|---|---|
| Jupiter Perps | 10 / 5 / 2.5 % | Liquidation closes the whole position; same as the app's Watch level (`components/ui/risk.tsx`) |
| Phoenix | 10 / 5 / 2.5 % | Same as the Watch level |
| GMTrade | 10 / 5 / 2.5 % | Same as the other perps; numbers unverified |
| Hyperliquid | 10 / 5 / 2.5 % | Sent to the book the moment the mark crosses, and the mark we read is the one it liquidates on; Hyperliquid's own 15-min candles give a p99.9 adverse 30-min move of 4.1–4.9 % (BTC, ETH, SOL, HYPE; docs/hyperliquid.md), inside Danger 5 % |
| Kamino | 12 / 6 / 3 % | Liquidators act on a fresher price than the stored one we read; Danger 6 % ≈ 4.6 % (30 min) + a few minutes of price age |
| marginfi | 12 / 6 / 3 % | Liquidators push their own price; bank prices on chain were measured up to ~5 min apart (p90 ~4 min, docs/lending-positions.md), p99.9 5-min SOL move ≈ 2 % |
| Jupiter Lend | 10 / 5 / 2.5 % | Liquidated on the public oracle update; our price follows it within 0.071 % (docs/lending-positions.md) |

A user's own % (tab field, Telegram link field, `/threshold`) replaces the protocol line for every position of that
scope / subscription; empty or `auto` = the defaults. Health-buffer positions (no SOL trigger) use the same lines.

## Rules (lib/alerts/tiers.ts, shared by tab and Telegram)

- One alert per tier crossing; hysteresis 0.5 pp at every line.
- A tier higher than the last alert goes at once. The same or a lower tier again waits 30 min after the last message
  for that position (alert or recovery), then goes if still there (held, not dropped).
- Inside a tier, a distance that halved since the last alert re-alerts ("closer"), at most every 15 min.
- Back above the line + 0.5 pp: one "Back above" line, only if an alert was sent; it restarts the 30-min cool-down,
  so a position flapping at the line sends one alert and one recovery per 30 min.
- Unknown distance keeps the state; closed positions are dropped; Liquidated is sent once.
- Telegram: one message per subscription per check (all its events, most severe first); at most 6 messages per chat per
  rolling hour, 12 when the message has Imminent or Liquidated. Over the cap nothing is sent and the alerts are
  re-evaluated at the next check. A failed send keeps the alert for the next check (v1 marked it sent first).
- v1 state (array of ids below the single line) is read as "Watch already sent": v1 subscribers hear only about a worse
  tier. v1 subscriptions keep their number as their own line; new subscriptions default to `auto`.

## Telegram message

```
🟠 Danger: Kamino SOL / USDC (XxC4…DTZj)
5.6% SOL move to liquidation · SOL $61.04 · liq. $57.60
[Network busy: a repay or deposit may land late.]
https://<site>/w/<wallet>?pos=kamino%3A<obligation>&act=add
```

Plain text, no `parse_mode`; labels are stripped of control and direction characters and line breaks and capped at 64
characters. The link is unchanged (`lib/alerts/deeplink.ts`).

Network hint (`lib/alerts/congestion.ts`): for Kamino and marginfi only, `getRecentPrioritizationFees` on the account
the app's own repay / deposit writes (Kamino main SOL reserve, marginfi SOL bank). Busy = in ≥ 25 % of the last 150
slots the lowest landed priority fee was ≥ the app's own CU price (50,000 µlamports/CU), i.e. our transaction would wait.
Asked at most once per protocol per run and only when such a message goes out; a failed call sends the alert without
the line. Calm baseline measured 2026-12-09 ~20:45Z on the public RPC: Kamino SOL reserve p75 0 (1 of 150 slots
non-zero), marginfi SOL bank p75 0; JLP pool p75 17,507. Busy threshold not checked against a real congestion event.

Commands: `/status` (each position with its tier, then the lines), `/threshold <0.5–50|auto>` (all wallets of the
chat; re-evaluates from scratch), `/stop` (also clears the chat's cap record).

## Cost per 5-min run

| | v1 | v2 |
|---|---|---|
| Redis commands | 3 + N (subs) + N (state read) + N (state write, every run) + 1 per alert (dedupe key) | 3 + N + N + state write only when it changed + 2 per chat that gets a message (cap read / write) |
| at 300 subscriptions, quiet run | ≈ 903 | ≈ 603 |
| Lending / GMTrade discovery cache | unchanged (not counted above) | unchanged |
| RPC | unchanged reads | + ≤ 2 `getRecentPrioritizationFees` (1 credit each on Helius-type plans), only in runs that send a Kamino / marginfi alert |

Dry run (2 subscriptions): 7 Redis commands per quiet run, 13 max; 6 fee calls over 49 checks (one per run that sent a
Kamino / marginfi message).

## Dry run: the 2026-12-04 drop

`npx tsx scripts/alerts-dry-run.ts`: the production adapters (Upstash store, Telegram sender, fee check) over a fake
fetch; nothing is sent. Synthetic wallets and liquidation prices; SOL = Binance 5-min opens 17:00–21:00Z, one check per
5 min. Chat 101 follows wallet A with `auto` lines (Kamino liq. $57.60, marginfi $58.90, Jupiter SOL long $59.80,
Jupiter Lend $54.00); chat 202 wallet B with `/threshold 4` (Phoenix SOL short, liq. $65.60). The fee market is
synthetic: busy when SOL fell > 0.5 % in the last 5 min. Wallet and position addresses replaced by `<wallet>` and
`<position>` below.

```
--- 17:00Z chat 202 (SOL 64.27)
🟡 Watch: Phoenix SOL short (ASkx…YaJD)
2.1% to liquidation · SOL $64.27 · liq. $65.60
https://kroklabs.com/w/<wallet>?pos=phx%3A0%3ASOL-PERP

--- 17:00Z chat 101 (SOL 64.27)
🟡 Watch: Kamino SOL / USDC (XxC4…DTZj)
10.4% SOL move to liquidation · SOL $64.27 · liq. $57.60
https://kroklabs.com/w/<wallet>?pos=kamino%3A<position>&act=add

🟡 Watch: marginfi SOL / USDT (XxC4…DTZj)
8.4% SOL move to liquidation · SOL $64.27 · liq. $58.90
https://kroklabs.com/w/<wallet>?pos=marginfi%3A<position>&act=add

🟡 Watch: Jupiter SOL long (XxC4…DTZj)
7.0% to liquidation · SOL $64.27 · liq. $59.80
https://kroklabs.com/w/<wallet>?pos=jup%3A<position>&act=add

--- 17:10Z chat 202 (SOL 64.32)
🟠 Danger: Phoenix SOL short (ASkx…YaJD)
2.0% to liquidation · SOL $64.32 · liq. $65.60
https://kroklabs.com/w/<wallet>?pos=phx%3A0%3ASOL-PERP

--- 18:45Z chat 101 (SOL 62.94)
🟠 Danger: Jupiter SOL long (XxC4…DTZj)
5.0% to liquidation · SOL $62.94 · liq. $59.80
https://kroklabs.com/w/<wallet>?pos=jup%3A<position>&act=add

--- 18:55Z chat 202 (SOL 62.57)
✅ Back above 4%: Phoenix SOL short (ASkx…YaJD) · 4.8% to liquidation

--- 18:55Z chat 101 (SOL 62.57)
🟠 Danger: marginfi SOL / USDT (XxC4…DTZj)
5.9% SOL move to liquidation · SOL $62.57 · liq. $58.90
Network busy: a repay or deposit may land late.
https://kroklabs.com/w/<wallet>?pos=marginfi%3A<position>&act=add

--- 19:50Z chat 101 (SOL 62.46)
🟠 Danger: marginfi SOL / USDT (XxC4…DTZj)
5.7% SOL move to liquidation · SOL $62.46 · liq. $58.90
https://kroklabs.com/w/<wallet>?pos=marginfi%3A<position>&act=add

--- 20:20Z chat 101 (SOL 61.31)
🔴 Liquidation imminent: Jupiter SOL long (XxC4…DTZj)
2.5% to liquidation · SOL $61.31 · liq. $59.80
https://kroklabs.com/w/<wallet>?pos=jup%3A<position>&act=add

--- 20:25Z chat 101 (SOL 61.04)
🟠 Danger: Kamino SOL / USDC (XxC4…DTZj)
5.6% SOL move to liquidation · SOL $61.04 · liq. $57.60
https://kroklabs.com/w/<wallet>?pos=kamino%3A<position>&act=add

--- 20:30Z chat 101 (SOL 60.66)
🔴 Liquidation imminent: marginfi SOL / USDT (XxC4…DTZj)
2.9% SOL move to liquidation · SOL $60.66 · liq. $58.90
Network busy: a repay or deposit may land late.
https://kroklabs.com/w/<wallet>?pos=marginfi%3A<position>&act=add

checks 49, messages 10, Redis commands per run min 7 / median 7 / max 13, fee RPC calls 6 (6)
```

The Jupiter Lend position (14–16 % away) never alerted; under a single 10 % line the Kamino one (10.4 % at 17:00)
would not have either.

## Not verified

- Sends through the real bot and the deployed worker; Telegram rendering of the emoji on every client.
- Phoenix and GMTrade liquidation speed (not in the race data); Jupiter Perps keeper speed.
- The busy threshold against a real congestion event; whether the marginfi SOL bank reflects the fee market of a
  non-SOL repay.
- The price moves come from a CEX (Binance), not from the protocols' oracles.

# kroklabs-data

Market liquidation map snapshots for [Krok Labs](https://kroklabs.com), written every 10 minutes by
`.github/workflows/snapshot.yml` to the `data` branch:

- `index.json`, `map-SOL.json`, `map-ETH.json`, `map-BTC.json`: Jupiter Perps open positions aggregated into
  liquidation-price buckets.
- `lending-SOL.json`: Kamino, marginfi and Jupiter Lend borrowers' SOL liquidation levels, aggregated the same way.
- `history/<MARKET>-<YYYY-MM-DD>.json`: one row per snapshot (time, slot, mark, long/short totals).
- `history/maps/<MARKET>-<YYYY-MM-DD>.json`: the full bucket map once per UTC hour (map history and replay on /map).
- `history/days.json`: which days have row and hourly-map files, per market.
- `liquidations/recent.json`: the latest liquidations per venue (Jupiter Perps, Kamino, marginfi, Jupiter Lend,
  GMTrade): venue, market, side, size, penalty, time, move from entry, and what each run covered.

Only sums and counts per price bucket, and liquidations without any account. No wallet, position, obligation or account address is ever published; the
workflow refuses to commit a file that contains an address-like string.

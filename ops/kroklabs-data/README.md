# kroklabs-data

Market liquidation map snapshots for [Krok Labs](https://kroklabs.com), written every 10 minutes by
`.github/workflows/snapshot.yml` to the `data` branch:

- `index.json`, `map-SOL.json`, `map-ETH.json`, `map-BTC.json`: Jupiter Perps open positions aggregated into
  liquidation-price buckets.
- `lending-SOL.json`: Kamino, marginfi and Jupiter Lend borrowers' SOL liquidation levels, aggregated the same way.
- `history/<MARKET>-<YYYY-MM-DD>.json`: one row per snapshot (time, slot, mark, long/short totals).

Only sums and counts per price bucket. No wallet, position, obligation or account address is ever published; the
workflow refuses to commit a file that contains an address-like string.

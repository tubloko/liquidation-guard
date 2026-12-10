# @kroklabs/core

Liquidation math, account decoders and transaction checks for Solana perps and lending, plus Hyperliquid. The open
core of [Krok Labs](https://kroklabs.com): the parts of the app that anyone can check.

- **Venues:** Jupiter Perps, Phoenix, GMTrade (perps); Kamino Lend, marginfi, Jupiter Lend (lending); Hyperliquid
  (perps, EVM accounts).
- **Pure functions.** No network calls, no keys, no environment variables. You read the accounts with your own RPC (or
  fetch the venue's public API answer) and pass the bytes or JSON in. Readers that need several reads take an injected
  I/O object (`LendingIo`, `GmtradeIo`, `HlIo`, `Gma`, `Gmo`).
- **Exact where the chain is exact:** on-chain amounts stay `bigint` until the final USD float.
- ESM only, TypeScript types included, Node 22+ or any bundler.

## Install

```sh
npm install @kroklabs/core
```

Every module is its own entry point (there is no root import), so a bundle only carries what it imports:

```ts
import { buildJupiterWallet, walletAccountKeys } from "@kroklabs/core/jupiter/positions";
```

## Example: a wallet's Jupiter Perps liquidation prices

```ts
import { Connection, PublicKey } from "@solana/web3.js";
import { buildJupiterWallet, walletAccountKeys } from "@kroklabs/core/jupiter/positions";

const owner = "<wallet address>";
const conn = new Connection("<your RPC URL>", "confirmed");
const keys = walletAccountKeys(owner); // 12 position PDAs + 6 custodies, one getMultipleAccounts
const { context, value } = await conn.getMultipleAccountsInfoAndContext(keys.map((k) => new PublicKey(k)));
const wallet = buildJupiterWallet(owner, context.slot, value.map((a) => (a ? new Uint8Array(a.data) : null)), Math.floor(Date.now() / 1000));
for (const p of wallet.positions) console.log(p.market, p.side, p.sizeUsd, "liquidates at", p.liquidationPrice);
```

The liquidation price includes the close fee (with the price-impact term) and the borrow fee projected to now. On the
recorded fixtures in `test/fixtures/jupiter` it matches perps-api.jup.ag within $0.01 for every position.

## Modules

| Path | What it does |
|---|---|
| `risk-core/jupiterMath`, `jupiterCarry`, `carryWindow` | Jupiter Perps liquidation price, close / borrow fees, carry per hour, reduce and close-all previews, collateral for a target liquidation price |
| `risk-core/phoenixMath` | Phoenix liquidation price and margin buffer in closed form |
| `risk-core/liqCost` | What a liquidation would cost at the liquidation price, per venue (penalty, share closed) |
| `risk-core/types`, `unify` | Venue-neutral position model, distance to liquidation, risk state (`safe` / `risk` / `liquidated` / `unknown`, fail closed) |
| `risk-core/whatIf` | Every position at a hypothetical price: PnL, buffer, status, liquidation order |
| `map/schema`, `map/queries` | The public liquidation-map JSON format (price buckets) and queries over it |
| `jupiter/*` | Perps account layouts (Position, Custody), PDAs, constants, `buildJupiterWallet` |
| `phoenix/trader` | Parser of Phoenix's public trader-state JSON (positions, subaccounts, liquidation price), hourly funding |
| `gmtrade/*` | GMTrade (GMX-Solana) Position / Market decoders, liquidation rule, funding and borrow rates, price query + parser, wallet reader |
| `lending/*` | Kamino, marginfi and Jupiter Lend decoders, the SOL-move liquidation price of a borrow position, per-wallet reader |
| `kamino/*`, `marginfi/*` | Repay / add-collateral transactions: account offsets, builder, structural allow-list, intent guard, fresh read, target-buffer math |
| `tx/*` | Jupiter Perps add-collateral and reduce requests: encoder, builder, structural allow-list, guard; wire parser; signed-bytes check (`verifySignedBytes`) |
| `hyperliquid/info`, `wallet` | Hyperliquid Info API parsers (clearinghouse, meta, spot, perp dexs) and the account reader |
| `hyperliquid/act/*` | Hyperliquid actions: msgpack + EIP-712 signing, wire format, guard (checks the action before and the signature after), one-time agent key flow, exchange answer parser |
| `rpc/proxy`, `lendingScans`, `historyCalls` | The JSON-RPC allow-list rules of a read-only proxy: methods, parameter shapes, the only transactions it relays (the four structural allow-lists above), response cap, upstream secrecy |

### The transaction checks

Before a wallet is asked to sign, each builder's output goes through two checks that do not trust the builder:
the **structural allow-list** (`checkStructure`, `checkReduceStructure`, `checkKaminoStructure`,
`checkMarginfiStructure`: only the expected programs and instructions, in order, no extra signer or writable account,
compute-unit caps) and the **intent guard** (`assertReduceIntent`, `assertKaminoIntent`, `assertMarginfiIntent`, ...:
every account re-derived, amounts and flags equal to what the user chose). After signing, `verifySignedBytes` checks
that the wallet returned the guarded message byte for byte and runs the guard again on the signed transaction.
`rpc/proxy` relays `simulateTransaction` / `sendTransaction` only for transactions that pass a structural allow-list.

## Sources and checks

Where each rule comes from and how it was checked against the protocols (mainnet transactions, simulations, the
protocols' own numbers):

| Doc | Covers |
|---|---|
| [docs/gmtrade.md](docs/gmtrade.md) | GMTrade clean-room rules, provenance of every offset and formula, checks against real liquidations |
| [docs/hyperliquid.md](docs/hyperliquid.md) | Hyperliquid Info API parsing, how each number is made, recomputation of the liquidation price |
| [docs/hyperliquid-actions.md](docs/hyperliquid-actions.md) | Hyperliquid add margin / reduce: signing, the one-time key, guard, SDK vectors, testnet |
| [docs/lending-levels.md](docs/lending-levels.md) | Kamino, marginfi and Jupiter Lend liquidation rules, the SOL-move solve, parity with each protocol |
| [docs/lending-positions.md](docs/lending-positions.md) | The per-wallet borrow reader, health buffer, scan shapes, parity |
| [docs/jupiter-partial-close.md](docs/jupiter-partial-close.md) | Jupiter Perps reduce and close-all requests: builder, checks, settlement against the program |
| [docs/kamino-actions.md](docs/kamino-actions.md) | Kamino repay / add collateral: builder, checks, simulations against real obligations |
| [docs/marginfi-actions.md](docs/marginfi-actions.md) | marginfi repay / add collateral: builder, checks, simulations against real accounts |

## Not included

The Krok Labs app stays private: UI, alerts (Telegram and in-tab), usage metrics, the data collectors behind the
public liquidation map, the RPC client and the edge gate of `/api/rpc` (origin check, rate limits), the AI assistant,
brand and site. This package makes no network request and ships no endpoint, key or secret.

## Status

0.x: the API may change between minor versions. Not audited. GMTrade figures are computed from public docs and chain
data and are not yet checked against GMTrade's own numbers (rows built here say so). Comments that point to `docs/…`
refer to [docs/](docs) in this repository.

## Provenance

- GMTrade: clean room, from the program's on-chain Anchor IDL, raw account data and GMTrade's public keeper API; no SDK
  or program source used.
- Kamino: account offsets and arithmetic from the klend IDL shipped in `@kamino-finance/klend-sdk` (MIT) and Kamino's
  mainnet transactions; klend itself is BUSL-1.1 and none of its code is used.
- marginfi: interface facts from the marginfi IDL (in `@0dotxyz/p0-ts-sdk`, MIT), the marginfi-v2 program (Apache-2.0)
  and marginfi's mainnet transactions.
- Jupiter Perps: decoded from on-chain accounts. This package does not call or re-serve Jupiter's API.
- Test fixtures are recorded mainnet bytes with every user wallet replaced by a synthetic key (`test/synthetic.ts`).

## Development

```sh
npm install
npm test          # vitest
npm run typecheck
npm run build     # tsc -> dist/ (.js + .d.ts)
```

## License

MIT, see [LICENSE](LICENSE).

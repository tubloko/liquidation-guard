# Hyperliquid actions: add margin and reduce (2026-12-10)

Hyperliquid rows were read-only (a link to Hyperliquid's trade page). They now open a sheet with two actions, signed in
the owner's own EVM wallet: **Add margin** and **Reduce**. The app never holds a key and never signs by itself. Code:
`lib/hyperliquid/act/*` (msgpack, sign, build, math, guard, exchange, agent), `lib/wallet/evm.ts`,
`lib/hooks/useEvmWallet.ts`, `components/collateral/HyperliquidActionSheet.tsx`, `components/wallet/EvmConnect.tsx`.
Tests: `test/hyperliquidSigning.test.ts` (SDK vectors), `test/hyperliquidActions.test.ts`. Testnet check:
`scripts/hyperliquid-testnet-sign.ts`. Screenshots: `scripts/hyperliquid-actions-screenshots.mjs` (output kept outside
the repo).

## The one limit that shapes everything: most wallets cannot sign orders

Hyperliquid has two signing schemes ([signing docs](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/signing),
official Python SDK `hyperliquid/utils/signing.py`):

| Scheme | Actions here | EIP-712 domain | Wallet support |
|---|---|---|---|
| **L1 action** | `order` (Reduce), `updateIsolatedMargin` (Add margin, isolated) | `Exchange`, **chainId 1337**, message `Agent {source: "a", connectionId: keccak(msgpack(action) ‖ nonce ‖ vault ‖ expiresAfter)}` | **Refused by MetaMask and Rabby** unless the wallet's active network is 1337 |
| **User-signed** | `usdClassTransfer` (Add margin, cross: spot USDC → perps) | `HyperliquidSignTransaction`, chainId = `signatureChainId` (any chain; we use the wallet's own) | Any wallet |

Evidence for the refusal (source code read 2026-12-10): MetaMask `MetaMask/core`
`packages/signature-controller/src/utils/validation.ts` throws `Provided chainId "…" must match the active chainId "…"`;
Rabby `src/background/controller/provider/controller.ts` `signTypedDataVlidation` throws `chainId should be same as
current chainId`. Phantom (EVM) and Coinbase Wallet are closed source: **not verified**. Hyperliquid's own web app avoids
this with an "API wallet" ("Enable trading"): the wallet signs `approveAgent` once (user-signed), and a key the web app
keeps in the browser signs every L1 action.

What the sheet does today (owner decision pending, see below):
- **Direct signing.** The wallet is asked to sign the L1 typed data itself. A wallet that refuses (chain-mismatch error)
  gets a plain message, "Do it on Hyperliquid", and nothing is sent. A wallet that signs passes the guard and the action
  is sent.
- **Spot → perps transfer** (cross positions of standard accounts) works in any wallet.
- **One-time key, built and tested, OFF** (`ONE_TIME_KEY_ENABLED = false` in `lib/hyperliquid/act/agent.ts`): per action,
  a fresh key in memory; the wallet signs `approveAgent` for it, named `krok valid_until <now + 10 min>` (a named agent,
  so Hyperliquid's own unnamed agent is untouched); the approval must recover to the owner and Hyperliquid must accept
  it; the key then signs exactly the guarded action and is zeroed. API wallets only sign: they cannot withdraw or send
  funds to another address (user-signed actions need the account's own key; `agentSendAsset` requires
  destination = source, exchange docs). Off because it means the app signs the order with a key it generated, which the
  brief ("never auto-sign") rules out without the owner's go.

## Sources (official, read 2026-12-10)

| Topic | Source |
|---|---|
| Exchange endpoint: `order` (a, b, p, s, r, t, c; tif Alo/Ioc/Gtc; grouping), `updateIsolatedMargin` (ntli = USD × 1e6), `usdClassTransfer`, `approveAgent` (1 unnamed + 3 named agents, `valid_until` ≤ 180 days), `expiresAfter` (not for user-signed actions; a stale one costs 5× rate limit) | https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/exchange-endpoint |
| Signing: two schemes, msgpack field order, trailing zeros, lowercase addresses, "use an SDK" | https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/signing |
| Nonces: 100 highest kept per signer, must be new and above the smallest, within (T − 2 d, T + 1 d); API wallets | https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/nonces-and-api-wallets |
| Asset ids: perps = index in `meta.universe`; HIP-3 = 100000 + 10000 × perpDexs index + index | SDK `hyperliquid/info.py` (`110000 + i × 10000` for `perp_dexs[1:]`) |
| Price/size rules: 5 significant figures, ≤ 6 − szDecimals decimals; size to szDecimals | SDK `exchange.py` `_slippage_price`, `float_to_wire` |
| Fees: `userFees.userCrossRate` = the user's taker rate | Info API, checked live 2026-12-10 (`feeSchedule.cross` 0.045% base) |
| Account mode: `userAbstraction` → `unifiedAccount` / `portfolioMargin` / `disabled` | Info API, checked live; docs `trading/account-abstraction-modes` |

## Reuse check (CLAUDE.md "before implementation")

| Option | Version / licence | Covers | Gaps / cost | Verdict |
|---|---|---|---|---|
| Official Python SDK `hyperliquid-dex/hyperliquid-python-sdk` | 0.24.1, MIT, pushed 2026-12-04 | the reference: `action_hash`, phantom agent, user-signed payloads, test vectors | Python, not usable in the browser | **reference + test vectors** |
| `@nktkas/hyperliquid` (community TS SDK) | MIT (read on its docs site) | full client incl. signing with viem/ethers wallets | brings a whole client, schema validation, websocket code into the browser bundle for 3 actions; community-maintained | not used |
| `viem` (`hashTypedData`, `recoverTypedDataAddress`) | MIT | EIP-712 + recovery | ~30–40 kB gzip for what 80 lines do; no msgpack | not used |
| `ethers` v6 | MIT | same | larger | not used |
| **`@noble/curves` 1.9.7 + `@noble/hashes` 1.8.0** | MIT, audited, published 2025-08-15 / 2025-04-21 | secp256k1 sign/recover, keccak-256 | already in the lockfile through `@solana/web3.js` (now pinned as direct deps; no new download) | **used** |
| Own msgpack subset + EIP-712 for flat types | ours | exactly the shapes signed here; floats refused | must match Python `msgpack.packb` byte for byte | **used**, checked against every SDK vector |
| Wallet: wagmi / RainbowKit / WalletConnect | MIT | many wallets, mobile via WalletConnect | large, needs a WalletConnect project id | not used: EIP-6963 + EIP-1193 in ~150 lines (`lib/wallet/evm.ts`) |

## Actions

| Button | Position | Action | Notes |
|---|---|---|---|
| Add margin | isolated | `updateIsolatedMargin {asset, isBuy: true, ntli}` (L1) | source: perps `withdrawable` (standard) or the unified USDC "available after maintenance" (`spotClearinghouseState.tokenToAvailableAfterMaintenance`) |
| Add margin | cross, standard account, main dex, spot USDC > 0 | `usdClassTransfer {toPerp: true}` (user-signed) | a cross position cannot take margin by itself: more USDC in the perps account is what moves it |
| Add margin | cross, unified / portfolio-margin, HIP-3, or no spot USDC | none | the sheet says why and links to Hyperliquid (spot USDC already backs the position; HIP-3 margin is on its own dex) |
| Reduce | any | one `order`: opposite side, `r: true`, IOC, price = mark ∓ bound (0.5 / 1 / 2 / 3%, default 1%), size rounded down to the lot | 25 / 50 / 75 / 100%, or (cross) "To 10/20/30%" distance; "What does not fill at once is cancelled" |

No builder fee, no cloid, no vault. L1 actions carry `expiresAfter = nonce + 90 s`: a signature left open in the wallet
cannot execute later at a stale bound. The sheet also refuses to sign a review older than 45 s.

## Preview math

From docs/hyperliquid.md: `liq = mark − side × m / |size| / (1 − l × side)`. We take `m` (margin available) back out of
Hyperliquid's own `liquidationPx` and move it by what the action changes:
- add margin: `m + amount` (isolated: that position; cross: the account, others held where they are);
- reduce, cross: `m + (l − fee) × mark × closed` (the closed part frees its maintenance margin and pays the taker fee);
- reduce, isolated: `m × kept / size − fee × mark × closed` (margin and maintenance shrink with the size: the price
  barely moves). **Our model, unverified on Hyperliquid.**
- target distance: closed forms (`addForDistance`, `reduceForDistance`), unit-tested to hit the target exactly.

The fill can be worse than the mark (down to the bound), so the "after" is ≈.

## Guard

Same model as the Solana sheets (`lib/tx/guard.ts`, `lib/tx/signed.ts`), for signed JSON:
1. Before the wallet: the action is checked field by field against the intent, independently of the builder (exact key
   lists, type, asset, closing side, reduce-only, IOC, size ≤ position and = what was chosen, lot and tick decimals,
   price within the bound and never past the mark, amount, add only, toPerp, the wallet's chain, mainnet, nonce). The
   object is frozen; the typed data shown is derived from it.
2. After the wallet: the typed data is rebuilt from the shown action and must equal the shown JSON; the signature must
   recover to the connected owner. Another account, another payload, another network flag or a broken signature →
   "Nothing was sent". Only the checked object is POSTed, from the browser to `https://api.hyperliquid.xyz/exchange`
   (already in the CSP `connect-src`).
3. After sending: the answer is parsed (filled / not filled inside the bound / refused / accepted / no clear answer),
   never retried, then `clearinghouseState` is re-read until the position changed.

Tamper cases are in `test/hyperliquidActions.test.ts` (23 action tampers, 5 signature cases).

## Wallet

`lib/wallet/evm.ts`: EIP-6963 discovery (MetaMask, Rabby, Phantom, Coinbase … announce themselves), `window.ethereum`
fallback, `eth_requestAccounts` (address only), `eth_chainId`, `eth_signTypedData_v4`, `accountsChanged`. Never
connects by itself. Connected accounts become "mine" (`lib/watchlist/access.ts` now accepts lowercase EVM addresses), so
the Solana states carry over: **active** → Sign; **mine** → "Switch to <label> in <wallet>", continues on
`accountsChanged`; **watch-only** → Preview + connect. Bundle: `/w` First Load 287 → 289 kB (the discovery store); the
sheet with the signer is a lazy chunk (41.6 kB, 14.2 kB gzip).

## Evidence

### SDK vectors (unit tests)

Every `sign_l1_action` vector in the SDK's `tests/signing_test.py` that has no foreign address (dummy action mainnet +
testnet, order Gtc mainnet + testnet, order with cloid, trigger order, scheduleCancel, createSubAccount, and the phantom
agent `connectionId` of a production order) matches r, s and v. The vault, subAccountTransfer, usdSend and withdraw
vectors also matched on 2026-12-10 but are not kept in the repo: their EVM addresses are not synthetic
(`test/noRealWallets.test.ts`).

### Testnet (2026-12-10, `scripts/hyperliquid-testnet-sign.ts`)

A throwaway key generated in memory stands in for the wallet; each action goes through build → `prepare` → sign the
shown typed data → `verifySigned` → the exact body, to `api.hyperliquid-testnet.xyz`. No account exists for the key, so
every action fails on business logic, and the error names the signer Hyperliquid recovered:

| Action | Answer | Recovered = our key |
|---|---|---|
| `updateIsolatedMargin` (L1, with `expiresAfter`) | "User or API Wallet 0x3828… does not exist." | yes |
| `order` reduce-only IOC (L1) | same | yes |
| `usdClassTransfer` (user-signed, chain 0xa4b1) | "Must deposit before performing actions. User: 0x3828…" | yes |
| control: signature over a different amount | refused locally by `verifySigned`; sent anyway: "User or API Wallet 0xee45… does not exist." | no (as it must) |
| `approveAgent` (one-time key path) | "Must deposit before performing actions. User: 0x3828…" | yes |

Full JSON next to the screenshots (`liq-radar/research/2026-12-10-hl-actions/testnet-signing.json`, outside the repo).
**Not done:** a filled testnet order or a real margin change. Hyperliquid's testnet faucet requires the same address to
have deposited on mainnet, so a funded throwaway testnet account was not obtainable without the owner.

### In the app (2026-12-10, `next start`, two public accounts, fake EIP-6963 wallet)

Watch-only Preview on an isolated BTC short of a unified account (available = USDC after maintenance), "What you sign"
for add margin and for a 50% reduce with the exact data; a fake wallet claiming the account: "Sign in wallet" appears,
the wallet refuses network 1337 → message, nothing sent; a cross SOL short of a standard account: "Move USDC from spot
to perps", the fake wallet returns a signature that is not the owner's → "not valid for the action shown. Nothing was
sent."; phone view: the top position's action opens the same sheet. Zero requests to `/exchange` during the run.

## Not verified

- Any mainnet action from this app (none sent; the owner does the first one).
- Which wallets other than MetaMask and Rabby refuse the chain-1337 domain (Phantom, Coinbase, OKX, hardware wallets).
- The isolated reduce model (liq. price ≈ unchanged) and the exact fee on HIP-3 markets (deployer fee scale).
- Orders under $10: Hyperliquid's minimum; whether a reduce-only partial below it is refused (the sheet warns).
- `usdClassTransfer` on an account in the discontinued DEX-abstraction mode.

## Owner decisions

1. **One-time key** (enables Add margin on isolated positions and Reduce in MetaMask / Rabby): the app would sign the
   one action with a key it generated after the wallet approves that key for 10 minutes. On: flip
   `ONE_TIME_KEY_ENABLED` (tested path). Off: those wallets get "Do it on Hyperliquid".
2. **The first real action** on mainnet, by the owner, from his own account (suggested: a 25% Reduce of a small
   position, or $10 Add margin on an isolated one), before the "Not yet proven on mainnet" line is removed.

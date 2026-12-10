# Hyperliquid actions: add margin and reduce (2026-12-10)

> Public notes for `@kroklabs/core`, from the Krok Labs app's documentation (published 2026-12-10). Parts that only
> concern the app (the sheet, the EVM wallet connector, the HTTP calls) are left out. Paths are this repository's.

Two actions on a Hyperliquid position, signed in the owner's own EVM wallet: **Add margin** and **Reduce**. Nothing
here holds a user key or signs by itself. Code: `src/hyperliquid/act/*` (msgpack, sign, build, math, guard, agent,
outcome = the exchange answer parser). Tests: `test/hyperliquidSigning.test.ts` (SDK vectors),
`test/hyperliquidActions.test.ts`. The POST to Hyperliquid's exchange endpoint and the wallet connector are in the app.

## Signing: why most wallets cannot sign orders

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

What the signing flow does (`signL1` in `src/hyperliquid/act/agent.ts`):
- **Direct signing first.** The wallet is asked to sign the L1 typed data itself. A wallet that signs passes the guard
  and the action is sent; no key is ever involved.
- **One-time key when the wallet refuses chain 1337** (`ONE_TIME_KEY_ENABLED = true`). Each review makes a fresh key in
  memory (`OneTimeKey`) and the app shows its approval in "What you sign" before the wallet opens: key address, name
  "krok", valid until <time> (10 min), "it cannot withdraw or send funds to another address", the exact approval typed
  data. On refusal (chain-mismatch error) the wallet signs exactly that approval (`approveAgent`, named
  `krok valid_until <nonce + 10 min>`: a named agent, so Hyperliquid's own unnamed agent is untouched); it must recover
  to the owner and Hyperliquid must accept it; the key then signs the guarded action once (`signOnce`; `verifySigned`
  checks it recovers to that key) and is zeroed. The app also zeroes the key on any error, on edit / tab switch /
  review again, on close, and when the tab is hidden. A key is never reused across actions.
- **Spot → perps transfer** (cross positions of standard accounts) is user-signed: any wallet, no key.

What an approved key can do (checked 2026-12-10 before enabling): Hyperliquid's official SDK, `examples/basic_agent.py`
(hyperliquid-dex/hyperliquid-python-sdk, last changed dfa299b, 2025-02-08): "The agent does not have permission to
transfer or withdraw funds." Official docs, nonces-and-api-wallets: "Note that API wallets are only used to sign." The
exchange-endpoint page lists agent-signable variants only for actions that keep funds in the account: "Agent Send
Asset" ("Similar to send asset, but can be signed by an agent. Destination must match the source address."), "Deposit
into staking (agent)", "Set User Abstraction (agent)". The gitbook pages themselves do not state "cannot withdraw" in
those words; the SDK example does. While approved (≤ 10 min) the key can trade the account, so it lives only in the
tab's memory and signs one action.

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

## Reuse check

| Option | Version / licence | Covers | Gaps / cost | Verdict |
|---|---|---|---|---|
| Official Python SDK `hyperliquid-dex/hyperliquid-python-sdk` | 0.24.1, MIT, pushed 2026-12-04 | the reference: `action_hash`, phantom agent, user-signed payloads, test vectors | Python, not usable in the browser | **reference + test vectors** |
| `@nktkas/hyperliquid` (community TS SDK) | MIT (read on its docs site) | full client incl. signing with viem/ethers wallets | brings a whole client, schema validation, websocket code into the browser bundle for 3 actions; community-maintained | not used |
| `viem` (`hashTypedData`, `recoverTypedDataAddress`) | MIT | EIP-712 + recovery | ~30–40 kB gzip for what 80 lines do; no msgpack | not used |
| `ethers` v6 | MIT | same | larger | not used |
| **`@noble/curves` 1.9.7 + `@noble/hashes` 1.8.0** | MIT, audited, published 2025-08-15 / 2025-04-21 | secp256k1 sign/recover, keccak-256 | already a dependency of `@solana/web3.js` | **used** |
| Own msgpack subset + EIP-712 for flat types | ours | exactly the shapes signed here; floats refused | must match Python `msgpack.packb` byte for byte | **used**, checked against every SDK vector |
| Wallet: wagmi / RainbowKit / WalletConnect | MIT | many wallets, mobile via WalletConnect | large, needs a WalletConnect project id | not used: the app's connector is EIP-6963 + EIP-1193 in ~150 lines |

## Actions

| Button | Position | Action | Notes |
|---|---|---|---|
| Add margin | isolated | `updateIsolatedMargin {asset, isBuy: true, ntli}` (L1) | source: perps `withdrawable` (standard) or the unified USDC "available after maintenance" (`spotClearinghouseState.tokenToAvailableAfterMaintenance`) |
| Add margin | cross, standard account, main dex, spot USDC > 0 | `usdClassTransfer {toPerp: true}` (user-signed) | a cross position cannot take margin by itself: more USDC in the perps account is what moves it |
| Add margin | cross, unified / portfolio-margin, HIP-3, or no spot USDC | none | the app says why and links to Hyperliquid (spot USDC already backs the position; HIP-3 margin is on its own dex) |
| Reduce | any | one `order`: opposite side, `r: true`, IOC, price = mark ∓ bound (0.5 / 1 / 2 / 3%, default 1%), size rounded down to the lot | 25 / 50 / 75 / 100%, or (cross) "To 10/20/30%" distance; "What does not fill at once is cancelled" |

No builder fee, no cloid, no vault. L1 actions carry `expiresAfter = nonce + 90 s`: a signature left open in the wallet
cannot execute later at a stale bound. The app also refuses to sign a review older than 45 s.

## Preview math

From [hyperliquid.md](hyperliquid.md): `liq = mark − side × m / |size| / (1 − l × side)`. We take `m` (margin available)
back out of Hyperliquid's own `liquidationPx` and move it by what the action changes (`src/hyperliquid/act/math.ts`):
- add margin: `m + amount` (isolated: that position; cross: the account, others held where they are);
- reduce, cross: `m + (l − fee) × mark × closed` (the closed part frees its maintenance margin and pays the taker fee);
- reduce, isolated: `m × kept / size − fee × mark × closed` (margin and maintenance shrink with the size: the price
  barely moves). **Our model, unverified on Hyperliquid.**
- target distance: closed forms (`addForDistance`, `reduceForDistance`), unit-tested to hit the target exactly.

The fill can be worse than the mark (down to the bound), so the "after" is ≈.

## Guard

Same model as the Solana transaction checks (`src/tx/guard.ts`, `src/tx/signed.ts`), for signed JSON
(`src/hyperliquid/act/guard.ts`):
1. Before the wallet: the action is checked field by field against the intent, independently of the builder (exact key
   lists, type, asset, closing side, reduce-only, IOC, size ≤ position and = what was chosen, lot and tick decimals,
   price within the bound and never past the mark, amount, add only, toPerp, the wallet's chain, mainnet, nonce). The
   object is frozen; the typed data shown is derived from it.
2. After the wallet: the typed data is rebuilt from the shown action and must equal the shown JSON; the signature must
   recover to the connected owner. Another account, another payload, another network flag or a broken signature →
   "Nothing was sent". Only the checked object is POSTed, from the browser to `https://api.hyperliquid.xyz/exchange`.
3. After sending: the answer is parsed (`src/hyperliquid/act/outcome.ts`: filled / not filled inside the bound /
   refused / accepted / no clear answer), never retried, then `clearinghouseState` is re-read until the position
   changed.

Tamper cases are in `test/hyperliquidActions.test.ts` (23 action tampers, 5 signature cases).

## Evidence

### SDK vectors (unit tests)

Every `sign_l1_action` vector in the SDK's `tests/signing_test.py` that has no foreign address (dummy action mainnet +
testnet, order Gtc mainnet + testnet, order with cloid, trigger order, scheduleCancel, createSubAccount, and the phantom
agent `connectionId` of a production order) matches r, s and v. The vault, subAccountTransfer, usdSend and withdraw
vectors also matched on 2026-12-10 but are not kept in the repository: their EVM addresses are not synthetic.

### Testnet (2026-12-10)

A throwaway key generated in memory stands in for the wallet; each action goes through build → `prepare` → sign the
shown typed data → `verifySigned` → the exact body, to `api.hyperliquid-testnet.xyz`. No account exists for the key, so
every action fails on business logic, and the error names the signer Hyperliquid recovered:

| Action | Answer | Recovered = our key |
|---|---|---|
| `updateIsolatedMargin` (L1, with `expiresAfter`) | "User or API Wallet … does not exist." | yes |
| `order` reduce-only IOC (L1) | same | yes |
| `usdClassTransfer` (user-signed, chain 0xa4b1) | "Must deposit before performing actions. User: …" | yes |
| control: signature over a different amount | refused locally by `verifySigned`; sent anyway: "User or API Wallet … does not exist." with another address | no (as it must) |
| `approveAgent` (one-time key path) | "Must deposit before performing actions. User: …" | yes |

A second run after the one-time key was switched on gave the same four results, plus `signL1` with a MetaMask-like
stand-in wallet (refuses chain 1337, signs the approval on 0xa4b1): (a) the approval POSTed by `signL1` → "Must deposit
before performing actions" (recovered = the user), `signL1` stopped there ("The order was not sent"), key wiped and
unused; (b) approval treated as accepted, the key signed the order once and that exact body went to testnet → "User or
API Wallet … does not exist." (recovered = the one-time key), key wiped.

**Not done:** a filled testnet order or a real margin change. Hyperliquid's testnet faucet requires the same address to
have deposited on mainnet, so a funded throwaway testnet account was not available.

### In the app (2026-12-10, two public accounts, a fake EIP-6963 wallet)

Watch-only preview on an isolated BTC short of a unified account (available = USDC after maintenance), "What you sign"
for add margin and for a 50% reduce with the exact data; a fake wallet claiming the account: "Sign in wallet" appears,
the wallet refuses network 1337 → message, nothing sent; a cross SOL short of a standard account: "Move USDC from spot
to perps", the fake wallet returns a signature that is not the owner's → "not valid for the action shown. Nothing was
sent." Zero requests to `/exchange` during the run.

## Not verified

- Any mainnet action (none sent yet).
- Which wallets other than MetaMask and Rabby refuse the chain-1337 domain (Phantom, Coinbase, OKX, hardware wallets).
- The isolated reduce model (liq. price ≈ unchanged) and the exact fee on HIP-3 markets (deployer fee scale).
- Orders under $10: Hyperliquid's minimum; whether a reduce-only partial below it is refused (the app warns).
- `usdClassTransfer` on an account in the discontinued DEX-abstraction mode.

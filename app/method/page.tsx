// "How this is computed": the one place for method text (copy review 2026-12-08, rule 4). Every card's "i" popover
// links here; the cards themselves carry numbers and warnings only. Seeded from README "How each number is computed".
import type { Metadata } from "next";
import Link from "next/link";
import { PROTOCOL_NAME, RULE } from "@/lib/lending/labels";
import { LENDING_PROTOCOLS } from "@/lib/data/lendingSchema";
import { ALERT_PROTOCOLS, DEFAULT_LINE, DEFAULT_WHY, PROTOCOL_LABEL } from "@/lib/alerts/tiers";
import { CORE_REPO_URL, coreDocUrl } from "@/lib/brand/name";

export const metadata: Metadata = {
  title: "How this is computed",
  description: "How Krok Labs computes liquidation prices, distances, carry, the liquidation map and the lending levels, and how often each number refreshes.",
};

export default function MethodPage() {
  return (
    <article className="prose-page">
      <h1>How this is computed</h1>
      <p>Every number is read from Solana accounts, Hyperliquid&apos;s public API or the venue&apos;s own API and computed in your browser. The liquidation math, venue decoders and transaction checks are public as the <a href={CORE_REPO_URL} target="_blank" rel="noreferrer">open core (MIT)</a>; the rest of the app is not.</p>

      <h2 id="distance">Distance</h2>
      <p><b>Perps:</b> how far the mark must move against the position, as a % of the mark. <b>Borrow positions:</b> how far SOL must move to the protocol&apos;s liquidation threshold. A borrow position that no SOL move liquidates (SOL on both sides, no SOL leg, a JLP leg) shows its health buffer instead: how much its weighted collateral can lose before the threshold.</p>

      <h2 id="positions">Positions and liquidation prices</h2>
      <ul>
        <li><b>Jupiter Perps:</b> computed from the position and custody accounts: max loss = size / max leverage + close fee + borrow fee projected to now. Checked against Jupiter&apos;s API for 189 positions in 149 wallets: all within $0.005. Read for up to 7 wallets per request.</li>
        <li><b>Phoenix:</b> Phoenix&apos;s own liquidation price from the trader state, read one wallet per second.</li>
      </ul>
      <p>Liquidation prices drift slowly as borrow fees and funding accrue.</p>

      <h2 id="gmtrade">GMTrade</h2>
      <p>Computed in your browser from the position and market accounts, with GMX v2&apos;s published rules: liquidated when collateral + PnL − borrow, funding and close fees falls below the market&apos;s minimum (a % of size, at least $1). Prices from GMTrade&apos;s keeper API (only token addresses are sent). Checked against 14 real liquidations, which all executed within 0.4–6 bps past the computed price; not yet against GMTrade&apos;s own numbers, so a GMTrade position is never shown as Safe: it reads <b>Unverified</b> instead, while Watch, Danger and Liquidated are shown and alerted. Burn / h is the measured borrow rate (≈ the market&apos;s curve until two market updates are seen) plus the current funding rate. No add collateral. <a href={coreDocUrl("gmtrade.md")} target="_blank" rel="noreferrer">Sources and checks</a>.</p>

      <h2 id="hyperliquid">Hyperliquid</h2>
      <p>Paste a 0x address to see a Hyperliquid account; Solana venues are not read for it, and Hyperliquid is not asked about Solana wallets. Positions come from Hyperliquid&apos;s public API (<span className="num">clearinghouseState</span>), read from your browser every 20 s, on the first perp dex and on the HIP-3 (builder-deployed) dexs the account uses; HIP-3 dexs are listed again every 5 minutes. The liquidation price is Hyperliquid&apos;s own, the same field its app shows. We recomputed it with Hyperliquid&apos;s published formula for 59 positions in 8 public accounts (standard and unified, cross and isolated, HIP-3): 54 matched to 0.001%; the other 5 were shorts that liquidate only above 1,500× the mark. Distance is measured on the mark price, which is what Hyperliquid liquidates on. A cross position&apos;s price assumes the account&apos;s other positions stay put. A portfolio-margin account is liquidated on its margin ratio instead, so its rows are never shown as Safe. Burn / h ≈ size × oracle price × this hour&apos;s funding rate. No what-if yet, no spot balances. <a href={coreDocUrl("hyperliquid.md")} target="_blank" rel="noreferrer">Sources and checks</a>.</p>
      <p><b>Hyperliquid actions.</b> Add margin (an isolated position: <span className="num">updateIsolatedMargin</span>; a cross position of a standard account: spot USDC moved to perps) and Reduce (one reduce-only immediate-or-cancel order at no worse than the mark ± 0.5–3%, default 1%). The app builds the action, checks every field against what you chose, shows it, and your wallet signs it as typed data; the signature must come from the position&apos;s owner over exactly the shown action before it is sent from your browser to Hyperliquid. No builder fee. The price after is ours: Hyperliquid&apos;s own liquidation price gives the margin available, which the action then changes (reducing a cross position frees its maintenance margin and pays your taker fee from <span className="num">userFees</span>). Many wallets (MetaMask, Rabby) refuse Hyperliquid&apos;s order and margin signatures because they are made for network 1337. Your wallet then approves a temporary key instead, as Hyperliquid&apos;s own app does: valid 10 minutes, shown before your wallet opens, kept only in this tab&apos;s memory, used for that one action and deleted; Hyperliquid&apos;s SDK states such a key cannot transfer or withdraw funds. Moving spot USDC is signed for your wallet&apos;s own network and works in any wallet. <a href={coreDocUrl("hyperliquid-actions.md")} target="_blank" rel="noreferrer">Sources and checks</a>.</p>

      <h2 id="burn">Burn / h</h2>
      <p><b>Jupiter:</b> measured growth of the custody&apos;s cumulative interest rate over a window of at least 5 minutes, times size; until a window exists, the borrow curve at current utilisation. <b>Phoenix:</b> funding paid or received in the last settled hour. <b>Hyperliquid:</b> size × oracle price × the current hour&apos;s funding rate (≈; funding is paid hourly).</p>

      <h2 id="what-if">What-if</h2>
      <p>Each position is evaluated at its own venue&apos;s mark moved by the same %. Jupiter: PnL after close and borrow fees; liquidation when equity reaches size / max leverage + fees. Phoenix: other markets in the subaccount are held at their current mark. Margin buffer = equity above the liquidation threshold. Nothing is fetched while you drag.</p>

      <h2 id="map">Liquidation map and “before you”</h2>
      <p>Every open Jupiter Perps position is decoded from chain and its liquidation price computed with the same code as the cockpit, at snapshot time. Each bar sums the size of positions whose liquidation price falls in that price bin (published buckets are $0.20 wide for SOL; narrow screens merge neighbours). Only aggregated buckets are published: no wallet or position addresses. Positions that liquidate more than 50% away are not drawn.</p>
      <p>“Before you” and the 5% / 10% move numbers are open interest in that snapshot, compared with the live mark. Snapshots older than 6 h are not used.</p>

      <h2 id="lending">Lending levels</h2>
      <p>Every borrower on Kamino (main market), marginfi (main group) and Jupiter Lend is decoded from chain and solved, with the protocol&apos;s own liquidation rule at its own prices, for the SOL price that liquidates it (SOL and liquid-staking tokens move together). Only buckets are published. Borrowers with a JLP leg are counted but not drawn: JLP holds SOL next to BTC, ETH and stables, and this model does not split it. Snapshots older than 24 h are not shown. <a href={coreDocUrl("lending-levels.md")} target="_blank" rel="noreferrer">Parity checks</a>.</p>

      <h2 id="borrow">Borrow positions</h2>
      <ul>
        {LENDING_PROTOCOLS.map((p) => (
          <li key={p}>
            <b>{PROTOCOL_NAME[p]}:</b> {RULE[p]}
          </li>
        ))}
      </ul>
      <p>Kamino markets other than the main market are read with the same rule and their own reserves, but only the main market was compared with Kamino&apos;s own numbers: those rows are marked Unverified. Deposit-only accounts (no debt) are not listed. <a href={coreDocUrl("lending-positions.md")} target="_blank" rel="noreferrer">Parity checks</a>.</p>

      <h2 id="liq-cost">If liquidated</h2>
      <p>An estimate of what a liquidation would cost at the liquidation price: the penalty (what the position loses beyond the debt repaid, or beyond the fees a normal close pays) and how much is repaid or closed. Read from each protocol&apos;s own parameters on chain and checked against recorded liquidations (September–December 2026).</p>
      <ul>
        <li><b>Kamino:</b> one liquidation repays up to 10% of the debt (the market&apos;s close factor), at most the largest borrow and $2.5M at once; it repeats while the position stays past the threshold. Penalty = the larger minimum liquidation bonus of the collateral and debt reserves (1% for SOL and stablecoins, 5% for ETH), capped by an elevation group&apos;s max bonus; with several reserves the worst pair is shown. If the LTV at the threshold reaches the market&apos;s insolvency level (95%), or a borrow is under $2, all of it can go. In 60 recorded liquidations the bonus matched in 56 (the 4 others had several reserves and paid less) and 53 repaid exactly 10%; none repaid more.</li>
        <li><b>marginfi:</b> liquidators may only bring the account back to its threshold, so the amount depends on how far the price goes past the liquidation price: shown per 1% past. Premium up to max(5%, marginfi&apos;s global liquidation max fee, now 6%), or the debt bank&apos;s classic fees (2.5% + 2.5%). Recorded receivership liquidations since 12 October 2026 paid 5.1–6.3%.</li>
        <li><b>Jupiter Lend:</b> the same restore-to-threshold rule, penalty = the vault&apos;s liquidation penalty (1–5% in the vaults read). It equalled reward / repaid in all 1,609 recorded liquidations.</li>
        <li><b>Jupiter Perps:</b> the whole position is closed and nothing is returned: on top of the close and borrow fees, the margin left (size / max leverage, 0.2% of size) is lost. In 24 recorded liquidations the amount kept was 75–100% of that (median 97.3%), as prices move past the liquidation price before execution.</li>
        <li><b>GMTrade:</b> the whole position is closed with a liquidation fee of size × the market&apos;s liquidation fee factor (0.03–0.05%); the collateral left is returned. Exact in 300 of 300 recorded liquidations.</li>
        <li><b>Phoenix:</b> not available: Phoenix publishes no liquidation fee or size rule.</li>
        <li><b>Hyperliquid:</b> the position is first closed with market orders on the book, with no liquidation fee, and the margin left stays yours; above $100k, 20% goes to the book at a time. Only if the book cannot close it before equity falls to 2/3 of the maintenance margin does the backstop vault take it (a cross position: every cross position), and then the maintenance margin is lost. So the line shows that worst case: up to the maintenance margin at the liquidation price.</li>
      </ul>

      <h2 id="liq-history">Liquidation history</h2>
      <p>The Liquidation history card lists a wallet&apos;s liquidations of the last 90 days. It is read in your browser when the card is on the board; our server never stores the address. Each row says where it comes from.</p>
      <ul>
        <li><b>Jupiter Perps:</b> the transactions of the wallet&apos;s position accounts. A liquidation is the program&apos;s own <span className="num">LiquidateFullPositionEvent</span>: size, execution price, entry price and the liquidation fee it kept (the penalty).</li>
        <li><b>Kamino:</b> the transactions of the wallet&apos;s obligations. Kamino writes no event, so the program&apos;s log lines are read: the bonus in bps, the amount repaid, and the borrow&apos;s USD value at the refresh just before. Penalty = repaid × bonus. Obligations that were closed since are not found.</li>
        <li><b>marginfi:</b> the transactions of the wallet&apos;s accounts in the main group. Receivership liquidations carry the USD value the program measured: penalty = assets seized − debt repaid. Classic liquidations carry token amounts only, so they are listed without USD values.</li>
        <li><b>GMTrade:</b> the wallet&apos;s liquidation trades from GMTrade&apos;s public indexer (each is the decoded event of the transaction). Penalty = the liquidation fee.</li>
        <li><b>Hyperliquid:</b> the account&apos;s fills and ledger from Hyperliquid&apos;s public API. A market liquidation has no liquidation fee: the penalty shown is the trading fee of those fills. A backstop takeover takes the margin left: that is the penalty.</li>
        <li><b>Jupiter Lend</b> liquidates a price range, not a position, so a wallet&apos;s own liquidations cannot be found from its accounts. <b>Phoenix</b> publishes no liquidation history.</li>
      </ul>
      <p>To stay within the shared RPC budget, the newest 40 Jupiter Perps and 30 Kamino and marginfi transactions are decoded per wallet. Hyperliquid keeps the latest 10,000 fills. When a venue was read only in part, the card says how much.</p>

      <h2 id="liq-feed">Latest liquidations</h2>
      <p>The strip on the map lists the latest liquidations across venues, with no wallet, account or transaction. A collector reads Solana about every 10 minutes. Jupiter Perps: the positions closed since the last run, each checked for the liquidation event. Kamino, marginfi and Jupiter Lend: every successful transaction of the program, decoded as above. Jupiter Lend repaid amounts are valued for stablecoin and SOL debt; penalty = repaid × the vault&apos;s liquidation penalty. GMTrade comes from its indexer. Hyperliquid has no market-wide liquidation list in its API and is not included.</p>
      <p>Size is the position closed (perps) or the debt repaid (lending). &ldquo;From entry&rdquo; is the execution price against the position&apos;s entry price. If the collector could not decode every transaction of a venue in the last 24 h, the strip says the counts may be low.</p>

      <h2 id="pulse">Market pulse</h2>
      <p>The &ldquo;Market&rdquo; chip in the header (on phones: the map and home page) sums up the last hour across SOL, BTC and ETH as Calm, Active or Hot. It uses aggregates only: no wallet or position. It refreshes every few minutes.</p>
      <ul>
        <li><b>Liquidations</b>: the size liquidated in the last hour on the venues of the Latest liquidations strip (Hyperliquid is not included), against the usual hour: the median hourly total of the 7 days before. <b>Hot</b> at 3× the usual hour and at least $2M; <b>Active</b> at 2× and at least $1M. Until a day of history exists, the lines are $3M and $1.5M.</li>
        <li><b>Price</b>: the move of SOL, BTC or ETH over the stored ~10-minute marks. <b>Hot</b> at 5% in 1 h; <b>Active</b> at 2.5% in 1 h or 10% in 24 h.</li>
        <li>The level is the higher of the two, held for three readings (about 30 minutes) so it does not flicker. A total marked &ldquo;≥&rdquo; is a lower bound: a venue was not read for part of the hour.</li>
        <li>Nearest wall: the closest of the map&apos;s five biggest walls ahead of the mark. Replay: the map from the start of the previous hour, run along the price since.</li>
      </ul>

      <h2 id="refresh">Refresh</h2>
      <p>Positions refresh every 20 s and Jupiter marks every 5 s, while the tab is visible. New borrow positions appear within about 5 minutes (Retry lists them now). The map is collected about every 10 minutes; its age is shown when it is stale.</p>

      <h2 id="alerts">Alerts</h2>
      <p><b>Tab alerts</b> are checked on every refresh, only while the tab is open and in front: browsers pause hidden tabs, so nothing is checked on another tab or with the window minimised. Coming back re-checks at once. <b>Telegram alerts</b> are checked every 5–15 minutes by a scheduled job: an early warning, not a guarantee.</p>
      <p>Each position has a watch line: your own %, or by default its protocol&apos;s line below. <b>Watch</b> starts at the line, <b>Danger</b> at half of it, <b>Imminent</b> at a quarter; each is sent once per crossing, and Imminent again if the distance halves (at most every 15 minutes). The same or a lower level comes back after 30 minutes at the earliest. Back above the line sends one Recovered line. Telegram sends at most one message per wallet per check and 6 per chat per hour (12 when one says Imminent or Liquidated); what is held back is checked again next time. A Kamino or marginfi alert says when the network&apos;s fees on that protocol are above what the app&apos;s own repay pays.</p>
      <p>Why the lines sit where they do: on Solana a liquidation lands the moment the price crosses. In our measurement of Sep–Nov 2026, Kamino winners that posted their own fresh price did so in the liquidation&apos;s own slot in 798 of 802 cases; marginfi winners that push their own price did so in the same slot in 52 of 52; Jupiter Lend liquidations land in the same block as the oracle update in 53% of cases (per venue: <Link href="/liquidations/speed">how fast liquidations happen</Link>). So an alert helps only before the line. Over the year to 9 Dec 2026, SOL moved against a position by more than 4.6% within 30 minutes in 1 of 1,000 windows (ETH 4.7%, BTC 3.5%; exchange candles), so Danger at 5% leaves room for a late check and time to act.</p>
      <ul>
        {ALERT_PROTOCOLS.map((p) => (
          <li key={p}>
            <b>{PROTOCOL_LABEL[p]}: {Math.round(DEFAULT_LINE[p] * 100)}%.</b> {DEFAULT_WHY[p]}
          </li>
        ))}
      </ul>

      <h2 id="add-collateral">Add collateral</h2>
      <p>One Jupiter Perps instruction that deposits into an existing position (size unchanged). It is checked instruction by instruction, simulated and shown in plain words before your wallet opens; after signing, the app checks that the signed bytes are exactly those (same instructions, accounts and blockhash) and broadcasts them itself. Jupiter&apos;s keeper executes the request seconds later.</p>

      <h2 id="reduce">Reduce</h2>
      <p>Closes part of a Jupiter Perps position (25, 50, 75 % or your own share, up to 90 %, or the share that reaches a distance you pick) and leaves all the collateral in it, so leverage falls and the liquidation price moves away. One instruction, createDecreasePositionMarketRequest, with the size to close, no collateral withdrawal, no swap and a price bound you choose (0.5–3 % from the mark); for stablecoins the transaction also creates your token account if it is missing. Same checks as add collateral. The preview uses Jupiter&apos;s settlement: the close fee on the closed size (base fee plus price impact) and the position&apos;s whole outstanding borrow fee are charged, PnL is realised on the closed part only, a net gain is paid out (SOL as SOL) and a net loss comes out of the collateral. Checked against the program&apos;s own settlement in simulation on real positions (to $0.0002). If the price moves past your bound before the keeper executes, the request is closed and nothing changes. “All” closes the whole position with Jupiter&apos;s own full-close request (size 0, entire-position flag): the collateral plus PnL, less the same fees on the full size, is paid out. A long can take the payout in USDC instead of SOL, ETH or BTC: Jupiter&apos;s keeper swaps it in its own pool at the oracle price, less the pool&apos;s swap fee (about 0.1 %, shown as an estimate). <a href={coreDocUrl("jupiter-partial-close.md")} target="_blank" rel="noreferrer">Checks</a>.</p>

      <h2 id="kamino-actions">Kamino: repay or add collateral</h2>
      <p>Repay part of a debt, or deposit more of a token the obligation already holds, from your wallet. The sheet shows what each option needs to reach the buffer you pick, and the new buffer and SOL liquidation price, with the rule above. The transaction refreshes the obligation&apos;s reserves, calls Kamino&apos;s repay or deposit instruction, then refreshes again, so the simulation returns the buffer Kamino itself computes; it is shown next to ours. Same checks as add collateral: allow-list, simulation, byte-identical signed transaction. “Repay all” uses Kamino&apos;s own full-repay amount, so nothing beyond the debt is taken. Not offered: obligations with a referrer, fixed-term debt, a rewards farm the obligation is not set up in. <a href={coreDocUrl("kamino-actions.md")} target="_blank" rel="noreferrer">Checks</a>.</p>

      <h2 id="marginfi-actions">marginfi: repay or add collateral</h2>
      <p>The same sheet for marginfi accounts of the main group. The transaction holds one marginfi instruction, lending_account_repay or lending_account_deposit, as marginfi&apos;s own app sends it; for SOL it is wrapped before and unwrapped after. The simulation returns the account as marginfi leaves it: the sheet values those balances with the rule above, next to our prediction. “Repay all” uses marginfi&apos;s repay-all flag, so the program takes exactly what is owed and closes the balance. Same checks as add collateral. Not offered: collateral in Kamino, Drift, Solend or Jupiter Lend banks, tokens with a transfer fee, locked accounts, other groups. <a href={coreDocUrl("marginfi-actions.md")} target="_blank" rel="noreferrer">Checks</a>.</p>

      <p><Link href="/privacy">Privacy</Link></p>
    </article>
  );
}

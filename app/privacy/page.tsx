// Privacy: the long text that used to sit in every page's footer, the RPC dialog and the waitlist card
// (copy review 2026-12-08). Linked from the footer.
import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Privacy",
  description: "What Krok Labs stores, what leaves your browser and how to delete it.",
};

export default function PrivacyPage() {
  return (
    <article className="prose-page">
      <h1>Privacy</h1>
      <p>No keys, no account, no custody. The app reads; the exceptions are the actions you sign in your own wallet: Jupiter Perps, Kamino and marginfi transactions, and Hyperliquid add margin and reduce. A signed Hyperliquid action goes from your browser straight to Hyperliquid, never through our server. A temporary Hyperliquid key, when your wallet needs one, exists only in this tab&apos;s memory and is deleted after its one action.</p>

      <h2 id="browser">Stored only in this browser</h2>
      <p>Your wallet list, labels, alert settings, board layout and RPC setting are kept in this browser&apos;s local storage. They are not sent to our server.</p>

      <h2 id="reads">What leaves your browser</h2>
      <ul>
        <li>The wallet addresses you view are sent to the services that read them: the Solana RPC, and the Jupiter and Phoenix APIs. A Hyperliquid (0x) address is sent only to Hyperliquid&apos;s public API.</li>
        <li>A <span className="num">/w/&lt;address&gt;</span> link reaches this site&apos;s request logs.</li>
        <li>The Liquidation history card, when it is on your board, reads the wallet&apos;s past transactions through the same RPC and asks GMTrade&apos;s public indexer (hosted by Subsquid) and Hyperliquid&apos;s public API for that wallet&apos;s liquidations. Our server forwards the RPC requests and does not store the address or the answers.</li>
        <li>Connecting a wallet shares your public key only (an EVM wallet: your address). Nothing is signed on connect.</li>
      </ul>

      <h2 id="feed">Latest liquidations</h2>
      <p>The liquidations strip on the map and <span className="num">/api/v0/liquidations/recent</span> publish no wallet, account or transaction: venue, market, side, size, penalty, time and price move only. The collector keeps no list of who was liquidated.</p>

      <h2 id="rpc">Your own RPC</h2>
      <p>The URL is saved in this browser&apos;s local storage. Requests go straight from your browser to your provider: position reads, and the simulation and sending of your own add-collateral transaction. The URL is not sent to our server, not logged and not put in a link. Your provider sees which wallets you look at. If it stops answering, reads fall back to the shared endpoint and the RPC button says so.</p>

      <h2 id="analytics">Analytics</h2>
      <p>Page views are counted with Vercel Web Analytics: no cookies, and wallet addresses are removed from the page address before it is counted.</p>

      <h2 id="usage">Usage counts</h2>
      <p>We count, in this site&apos;s Upstash Redis database: page views by section (such as <span className="num">/w</span> or <span className="num">/map</span>, never the full address), how often the action sheets (Jupiter, Kamino, marginfi, Hyperliquid) are opened, checked and signed, and how many distinct wallets the cockpit shows per day and week, in total and per venue. For that, the address goes to our server, which counts only a hash of it keyed with a random salt that changes every week and is deleted after it. The counter keeps no list of wallets, so no address can be read back or matched across weeks. No cookie, IP address or user agent is stored; a salted hash of your IP address is counted for one hour as abuse protection. Counts are kept for 10 weeks. With Do Not Track or Global Privacy Control on in your browser, nothing is sent.</p>

      <h2 id="telegram">Telegram alerts</h2>
      <p>Subscribing stores the chat id, the wallet address and your threshold, so the bot can message you. To avoid repeats it also keeps, per position, the last alert&apos;s level, distance and time, and for one hour the times messages were sent to the chat. <span className="num">/stop</span> in the chat deletes them.</p>

      <h2 id="waitlist">Pro alerts waitlist</h2>
      <p>If you leave a contact, we store the Telegram username or e-mail address, the time and version of your consent and the page it came from, for up to 12 months, to tell you once when Pro alerts open. No IP address, user agent or cookie is stored with it; a salted hash of your IP address is counted for one hour as abuse protection, then expires. You can delete it at any time from the same form.</p>

      <h2 id="feedback">Feedback</h2>
      <p>What you write in the Feedback form is sent to the developer&apos;s Telegram chat, together with the tags you pick, the contact you leave (optional), the page, the theme, a screen-size group (phone, tablet or desktop), the browser family and the app version. On a wallet page the address is sent only if you tick &ldquo;Attach the wallet on this page&rdquo;; otherwise the page is sent as <span className="num">/w/[address]</span>. A copy is kept in this site&apos;s Upstash Redis database: at most the 500 newest messages, all deleted 180 days after the latest one. No IP address, user agent or cookie is stored; a salted hash of your IP address is counted for one hour as abuse protection, then expires. Messages you write to the bot directly are forwarded to the same chat. To have yours deleted, ask in the same chat or form.</p>

      <p><Link href="/method">How this is computed</Link></p>
    </article>
  );
}

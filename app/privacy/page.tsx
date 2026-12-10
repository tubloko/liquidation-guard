// Privacy: the long text that used to sit in every page's footer, the RPC dialog and the waitlist card
// (copy review 2026-12-08). Linked from the footer.
import type { Metadata } from "next";
import Link from "next/link";
import { askEnv } from "@/lib/ask/config";
import { loginProviders } from "@/lib/auth/config";

export const metadata: Metadata = {
  title: "Privacy",
  description: "What Krok Labs stores, what leaves your browser and how to delete it.",
};

export default function PrivacyPage() {
  // The Ask Krok sections appear only where Ask (and its sign-in) is on (docs/ask.md).
  const ask = !!askEnv(process.env);
  const login = loginProviders(process.env);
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

      {ask && (
        <>
          <h2 id="ask">Ask Krok</h2>
          <ul>
            <li>What you type in Ask Krok goes to our server and to Anthropic (Claude API, USA), which writes the answer. Anthropic deletes API inputs and outputs within 30 days; if its safety systems flag a request, it may keep it for up to 2 years. API data is not used to train its models without permission.</li>
            <li>Your wallet goes with a question only when you tick &ldquo;Use this wallet&rdquo; for that question. Our server then reads that wallet&apos;s positions (Jupiter Perps, Phoenix, GMTrade, Kamino, marginfi, Jupiter Lend; for a 0x account, Hyperliquid) from the chain and the venues&apos; public APIs, as this page does, and sends their numbers to Anthropic, labelled P1, L1 and so on: not the wallet or position address. Otherwise nothing about your wallet is sent. The box is unticked again for the next question.</li>
            <li>Questions without a wallet may use web search and web page fetching, run by Anthropic: the search query goes to Anthropic&apos;s search provider, and the sites read see a request from Anthropic. Web search is never used in a question that carries your wallet. Numbers taken from a page are shown with a link to it.</li>
            <li>What we keep, in this site&apos;s Upstash Redis database, for 90 days: the question with addresses, e-mails, links and long numbers removed, the time, the page section, the model, the tools used, how many web searches ran, token counts and cost, how long it took, whether a wallet was shared and how the number check went. We do not keep the answer, your IP address, your e-mail or a wallet address.</li>
            <li>To enforce the free questions, a salted hash of your network (when signed in: of your e-mail) is counted for one day. The salt changes every day, so days cannot be linked.</li>
            <li>Answers explain and calculate; they are not financial advice. Ask Krok cannot sign or send anything: changes to a position are made only by you, in the action sheet, in your own wallet.</li>
          </ul>
        </>
      )}
      {login && (
        <>
          <h2 id="login">Sign-in for Ask Krok</h2>
          <p>Signing in gives you more questions a day. We keep no account: your e-mail address (from the code you type, or from Google) lives only in an encrypted session cookie in your browser, HttpOnly, for up to 30 days, set only when you sign in. Signing out deletes it.{login.google ? " With Google, Google sees that you signed in to Krok Labs and shares your e-mail address only." : ""}{login.email ? " A login code is e-mailed through Resend, which processes your address to deliver it; the code is kept for 5 minutes." : ""} Visitors who do not sign in get no cookie.</p>
        </>
      )}

      <p><Link href="/method">How this is computed</Link></p>
    </article>
  );
}

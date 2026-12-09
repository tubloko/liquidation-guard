// Public levels API docs (v0, free): endpoints, an example built from the bundled snapshot with the same code as the
// API (lib/publicApi/levels.ts), limits, terms and the commercial contact. Linked from the footer ("API") only, not
// from the cockpit. The long reference with full sample responses: docs/public-api.md.
import type { Metadata } from "next";
import Link from "next/link";
import bundledMap from "@/public/data/map-SOL.json";
import type { MarketMap } from "@/lib/data/mapSchema";
import { perpsLevels } from "@/lib/publicApi/levels";

export const metadata: Metadata = {
  title: "Public API",
  description: "Free JSON API of aggregated Jupiter Perps and Solana lending liquidation levels: endpoints, fields, limits and terms.",
};

const PERPS = "/api/v0/levels/perps/sol";
const LENDING = "/api/v0/levels/lending/sol";

function example(): { json: string; n: number } {
  const map = bundledMap as unknown as MarketMap;
  const full = perpsLevels(map, Date.parse(map.generatedAt) + 120_000);
  // The two largest long buckets stand in for the full list.
  const top = [...full.buckets].sort((a, b) => b.long.usd - a.long.usd).slice(0, 2).sort((a, b) => a.from - b.from);
  return { json: JSON.stringify({ ...full, buckets: top }, null, 2), n: full.buckets.length };
}

export default function DevelopersPage() {
  const ex = example();
  return (
    <article className="prose-page">
      <h1>Public API</h1>
      <p>Liquidation levels as JSON. Free, read-only, no key. Aggregates only: price buckets, sums and counts, never a wallet or position address.</p>

      <h2 id="endpoints">Endpoints</h2>
      <ul>
        <li><b className="num">GET {PERPS}</b> · Jupiter Perps. Position size in USD liquidated at each SOL price bucket, longs and shorts. Also <span className="num">btc</span> and <span className="num">eth</span>.</li>
        <li><b className="num">GET {LENDING}</b> · Kamino main market, marginfi and Jupiter Lend. Borrower debt in USD liquidated if SOL falls or rises to each price bucket, with totals per protocol.</li>
      </ul>
      <p>Paths are relative to this site. Both answer GET and the CORS preflight from any origin.</p>

      <h2 id="example">Example</h2>
      <p><span className="num">GET {PERPS}</span>, 2 of {ex.n} buckets shown:</p>
      <pre><code>{ex.json}</code></pre>

      <h2 id="fields">Fields</h2>
      <ul>
        <li><b>version</b> is <span className="num">v0</span>. Fields are only added within v0; a breaking change gets a new path.</li>
        <li><b>asOf</b>, <b>ageSeconds</b>, <b>freshness</b>: when the snapshot was read. Stale: perps over 30 min, lending over 4 h. Expired: over 6 h and 24 h.</li>
        <li><b>buckets</b> lists non-empty buckets only, lowest price first. <b>from</b> and <b>to</b> are USD prices on the <b>grid</b>.</li>
        <li>Perps: <b>long</b> liquidates if the price falls to the bucket, <b>short</b> if it rises. Each side has <b>usd</b> (position size) and <b>positions</b>.</li>
        <li>Lending: <b>solFalls</b> and <b>solRises</b>, each with <b>debtUsd</b> (the borrower&apos;s whole debt) and <b>borrowers</b>.</li>
        <li><b>outsideGrid</b>: liquidation prices more than 50% from the price at snapshot time.</li>
        <li>The perps answer carries no price feed. Compare the buckets with your own SOL price.</li>
      </ul>
      <p>How the levels are computed: <Link href="/method#map">Map</Link> and <Link href="/method#lending">Lending levels</Link>.</p>

      <h2 id="limits">Refresh and limits</h2>
      <ul>
        <li>Perps: a new snapshot about every 10 min. Answers are cached for 5 min.</li>
        <li>Lending: a new snapshot about every 3 h. Answers are cached for 30 min.</li>
        <li>About 30 requests a minute per network. Above that: <span className="num">429</span> with <span className="num">Retry-After</span>.</li>
      </ul>

      <h2 id="terms">Terms</h2>
      <p>Free, best effort, no uptime promise. Show &ldquo;Data: Krok Labs&rdquo; with a link to this site; for Jupiter data add &ldquo;Powered by Jupiter&rdquo;. Not financial advice.</p>

      <h2 id="commercial">Commercial access</h2>
      <p>Higher limits, history, other markets or per-wallet data: <a href="mailto:hello@kroklabs.com">hello@kroklabs.com</a>.</p>
    </article>
  );
}

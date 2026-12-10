// Public API v0: GET /api/v0/liquidations/recent — the latest liquidations across venues from the collector's feed
// (lib/liqHistory/feed.ts). Who-agnostic: venue, market, side, size, penalty, time, move from entry, source; no
// wallet, account or transaction. Same envelope, limit and terms as the levels API (lib/publicApi/levels.ts).
import { coverage, FEED_VENUES, totals, type FeedEvent, type LiqFeed } from "@/lib/liqHistory/feed";
import { VENUE_NAME, type LiqVenue } from "@/lib/liqHistory/types";
import { API_VERSION, DOCS_PATH, TERMS } from "./levels";

export const LIQ_CACHE = "public, max-age=60, s-maxage=300, stale-while-revalidate=600";
export const MAX_LIMIT = 200;
/** stale after 30 min, expired after 6 h without a collector run. */
const STALE_S = 30 * 60;
const EXPIRED_S = 6 * 3600;

export interface RecentQuery { limit: number; venue: LiqVenue | null; market: string | null }

/** Parses ?limit=&venue=&market=; an error string for a bad value. */
export function parseRecentQuery(url: URL): RecentQuery | string {
  const lim = url.searchParams.get("limit");
  const limit = lim === null ? 50 : Number(lim);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return `limit must be 1..${MAX_LIMIT}`;
  const v = url.searchParams.get("venue");
  if (v !== null && !(FEED_VENUES as readonly string[]).includes(v)) return `unknown venue; use one of: ${FEED_VENUES.join(", ")}`;
  const m = url.searchParams.get("market");
  if (m !== null && !/^[A-Za-z0-9:./+-]{1,24}$/.test(m)) return "bad market";
  return { limit, venue: (v as LiqVenue) ?? null, market: m ? m.toUpperCase() : null };
}

const matches = (q: RecentQuery) => (e: FeedEvent) =>
  (!q.venue || e.venue === q.venue) && (!q.market || e.market.toUpperCase() === q.market || e.market.toUpperCase().split(/[/+]/).includes(q.market));

export function recentLiquidations(feed: LiqFeed, q: RecentQuery, nowMs: number) {
  const nowSec = Math.floor(nowMs / 1000);
  const age = Math.max(0, Math.round((nowMs - Date.parse(feed.generatedAt)) / 1000));
  const f = matches(q);
  const t = totals(feed.events, nowSec - 86400, f);
  return {
    version: API_VERSION,
    dataset: "recent-liquidations",
    asOf: feed.generatedAt,
    ageSeconds: age,
    freshness: age > EXPIRED_S ? "expired" : age > STALE_S ? "stale" : "fresh",
    filter: { venue: q.venue, market: q.market, limit: q.limit },
    liquidations: feed.events.filter(f).slice(0, q.limit).map((e) => ({
      venue: e.venue,
      venueName: VENUE_NAME[e.venue],
      time: new Date(e.time * 1000).toISOString(),
      market: e.market,
      side: e.side ?? null,
      kind: e.kind,
      sizeUsd: e.sizeUsd,
      penaltyUsd: e.penaltyUsd,
      moveFromEntry: e.move ?? null,
      source: e.source,
    })),
    last24h: {
      count: t.count,
      sizeUsd: Math.round(t.sizeUsd),
      penaltyUsd: Math.round(t.penaltyUsd),
      byVenue: Object.fromEntries(Object.entries(t.byVenue).map(([k, v]) => [k, { count: v.count, sizeUsd: Math.round(v.sizeUsd), penaltyUsd: Math.round(v.penaltyUsd) }])),
    },
    coverage: Object.fromEntries(
      FEED_VENUES.map((v) => {
        const c = coverage(feed.venues[v], nowSec - 86400);
        return [v, { last24h: c === null ? null : Math.round(c * 1000) / 1000, error: feed.venues[v]?.error ?? null }];
      }),
    ),
    source: {
      venues: FEED_VENUES.map((v) => VENUE_NAME[v]),
      data:
        "Liquidation transactions read from Solana every ~10 min: Jupiter Perps, marginfi and Jupiter Lend events and Kamino program logs decoded from chain; GMTrade from its public indexer (decoded TradeEvents)",
      method:
        "Size: position size (perps) or debt repaid (lending), USD. Penalty: Jupiter Perps liquidation fee in the event; Kamino repaid x bonus; marginfi seized - repaid; Jupiter Lend repaid x the vault's penalty; GMTrade liquidation fee. coverage = share of the programs' transactions the collector decoded",
    },
    attribution: "Data: Krok Labs · liquidations read from Solana",
    terms: TERMS,
    docs: DOCS_PATH,
  };
}

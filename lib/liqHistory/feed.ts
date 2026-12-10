// The live liquidations feed file (`liquidations/recent.json` in the data branch, written by scripts/liq-feed.ts):
// the latest liquidations per venue, who-agnostic. Pure: schema, merge, parse, totals. Rules (docs/liq-history.md):
//   - no wallet, position, obligation, account address or transaction signature: an event's id is the first 16 hex
//     characters of sha256(signature), enough to deduplicate, and the workflow refuses any address-like string;
//   - each venue says what the collector covered (transactions listed vs decoded per run) so a gap is visible.
import type { LiqEvent, LiqSource, LiqVenue } from "./types";
import { LIQ_VENUES } from "./types";

export const FEED_FILE = "liquidations/recent.json";
export const FEED_VERSION = 1;
/** Events kept per venue, and their maximum age. */
export const KEEP_PER_VENUE = 60;
export const KEEP_DAYS = 7;
/** Coverage runs kept per venue (one per collector run, ~10 min apart: about a day). */
export const KEEP_RUNS = 150;
/** Venues in the feed (Hyperliquid's API has no market-wide liquidation list). */
export const FEED_VENUES: readonly LiqVenue[] = ["jupiter", "kamino", "marginfi", "jlend", "gmtrade"];

export interface FeedEvent {
  id: string;
  venue: LiqVenue;
  time: number;
  market: string;
  side?: "long" | "short";
  sizeUsd: number | null;
  penaltyUsd: number | null;
  move?: number | null;
  kind: LiqEvent["kind"];
  source: LiqSource;
}

export interface FeedRun { at: number; from: number; to: number; listed: number; checked: number }
export interface FeedVenue {
  /** Newest block time the collector has read up to (unix s). */
  scannedTo: number;
  runs: FeedRun[];
  /** Last error of this venue's read, if the last run failed. */
  error?: string;
}

export interface LiqFeed {
  version: number;
  generatedAt: string;
  venues: Partial<Record<LiqVenue, FeedVenue>>;
  events: FeedEvent[];
}

export const emptyFeed = (): LiqFeed => ({ version: FEED_VERSION, generatedAt: new Date(0).toISOString(), venues: {}, events: [] });

const r2 = (x: number | null | undefined) => (x === null || x === undefined || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);

/** A decoded event → its public form (drops account and transaction). */
export function toFeedEvent(e: LiqEvent, id: string): FeedEvent {
  const f: FeedEvent = { id, venue: e.venue, time: e.time, market: e.market, sizeUsd: r2(e.sizeUsd), penaltyUsd: r2(e.penaltyUsd), kind: e.kind, source: e.source };
  if (e.side) f.side = e.side;
  if (e.move !== undefined && e.move !== null && Number.isFinite(e.move)) f.move = Math.round(e.move * 1e5) / 1e5;
  return f;
}

/** New events into the feed: deduplicated by id, newest first, at most KEEP_PER_VENUE per venue and KEEP_DAYS old. */
export function mergeEvents(old: FeedEvent[], add: FeedEvent[], nowSec: number): FeedEvent[] {
  const byId = new Map<string, FeedEvent>();
  for (const e of [...old, ...add]) byId.set(e.id, e);
  const all = [...byId.values()].filter((e) => e.time >= nowSec - KEEP_DAYS * 86400).sort((a, b) => b.time - a.time || a.id.localeCompare(b.id));
  const per = new Map<LiqVenue, number>();
  return all.filter((e) => {
    const n = (per.get(e.venue) ?? 0) + 1;
    per.set(e.venue, n);
    return n <= KEEP_PER_VENUE;
  });
}

export function addRun(v: FeedVenue | undefined, run: FeedRun, scannedTo: number, error?: string): FeedVenue {
  const runs = [...(v?.runs ?? []), run].slice(-KEEP_RUNS);
  const out: FeedVenue = { scannedTo: Math.max(scannedTo, v?.scannedTo ?? 0), runs };
  if (error) out.error = error.slice(0, 160);
  return out;
}

const isNum = (x: unknown) => typeof x === "number" && Number.isFinite(x);
const numOrNull = (x: unknown) => x === null || isNum(x);
const VENUES = new Set<string>(LIQ_VENUES);
const SOURCES = new Set(["event", "log", "indexer", "api"]);
const KINDS = new Set(["full", "partial", "backstop"]);

export function isFeedEvent(x: unknown): x is FeedEvent {
  const e = x as FeedEvent;
  return (
    !!e &&
    typeof e === "object" &&
    typeof e.id === "string" &&
    /^[0-9a-f]{16}$/.test(e.id) &&
    VENUES.has(e.venue) &&
    isNum(e.time) &&
    typeof e.market === "string" &&
    e.market.length <= 40 &&
    (e.side === undefined || e.side === "long" || e.side === "short") &&
    numOrNull(e.sizeUsd) &&
    numOrNull(e.penaltyUsd) &&
    (e.move === undefined || numOrNull(e.move)) &&
    KINDS.has(e.kind) &&
    SOURCES.has(e.source)
  );
}

/** Reads a feed file; bad events and venues are dropped, a wrong shape gives null. */
export function parseFeed(x: unknown): LiqFeed | null {
  const f = x as LiqFeed;
  if (!f || typeof f !== "object" || f.version !== FEED_VERSION || typeof f.generatedAt !== "string" || !Array.isArray(f.events)) return null;
  const venues: LiqFeed["venues"] = {};
  for (const [k, v] of Object.entries(f.venues ?? {})) {
    if (!VENUES.has(k) || !v || !isNum(v.scannedTo) || !Array.isArray(v.runs)) continue;
    venues[k as LiqVenue] = {
      scannedTo: v.scannedTo,
      runs: v.runs.filter((r) => r && isNum(r.at) && isNum(r.from) && isNum(r.to) && isNum(r.listed) && isNum(r.checked)),
      ...(typeof v.error === "string" ? { error: v.error } : {}),
    };
  }
  return { version: FEED_VERSION, generatedAt: f.generatedAt, venues, events: f.events.filter(isFeedEvent) };
}

/** Share of listed transactions the collector decoded since `sinceSec` (1 = complete), per venue; null = no runs. */
export function coverage(v: FeedVenue | undefined, sinceSec: number): number | null {
  const runs = (v?.runs ?? []).filter((r) => r.to >= sinceSec);
  const listed = runs.reduce((s, r) => s + r.listed, 0);
  const checked = runs.reduce((s, r) => s + r.checked, 0);
  if (!runs.length) return null;
  return listed === 0 ? 1 : Math.min(1, checked / listed);
}

export interface FeedTotals { count: number; sizeUsd: number; penaltyUsd: number; byVenue: Partial<Record<LiqVenue, { count: number; sizeUsd: number; penaltyUsd: number }>> }

export function totals(events: FeedEvent[], sinceSec: number, filter?: (e: FeedEvent) => boolean): FeedTotals {
  const t: FeedTotals = { count: 0, sizeUsd: 0, penaltyUsd: 0, byVenue: {} };
  for (const e of events) {
    if (e.time < sinceSec || (filter && !filter(e))) continue;
    const v = (t.byVenue[e.venue] ??= { count: 0, sizeUsd: 0, penaltyUsd: 0 });
    t.count++;
    v.count++;
    t.sizeUsd += e.sizeUsd ?? 0;
    v.sizeUsd += e.sizeUsd ?? 0;
    t.penaltyUsd += e.penaltyUsd ?? 0;
    v.penaltyUsd += e.penaltyUsd ?? 0;
  }
  return t;
}

/** The market an event moves with, for the /map strip: perps market symbol, or the lending pair's legs. */
export function touches(e: FeedEvent, symbol: string): boolean {
  const s = symbol.toUpperCase();
  if (e.side) return e.market.toUpperCase() === s;
  return e.market
    .toUpperCase()
    .split(/[/+]/)
    .some((leg) => leg === s || (s === "SOL" && /SOL$/.test(leg)) || (s === "BTC" && /BTC$/.test(leg)) || (s === "ETH" && /ETH$/.test(leg)));
}

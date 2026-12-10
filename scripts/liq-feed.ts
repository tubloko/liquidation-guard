// Live liquidations feed collector. Run by the snapshot workflow after the map (ops/kroklabs-data/.github/workflows/
// snapshot.yml; every ~10 min) and locally with `npx tsx scripts/liq-feed.ts --out <dir>`. Writes
// `<out>/liquidations/recent.json` (lib/liqHistory/feed.ts): the latest liquidations per venue with no address, no
// signature and no account, plus what each run covered; and `<out>/liquidations/series.json` (lib/pulse/series.ts):
// 10-min totals for the market pulse. Read-only RPC; nothing is signed or sent.
//
// Per venue, from the last block time read (first run: the last 10 min):
//   Jupiter Perps  positions closed or re-opened since then: getProgramAccounts on Position accounts per 256-s window
//                  (memcmp on updateTime bytes 1..7 with size 0, and on openTime bytes 1..7), then per position its
//                  transactions in the window (getSignaturesForAddress limit 8 + getTransaction) →
//                  LiquidateFullPositionEvent. A close by the owner decodes to nothing. (Scanning the program instead
//                  would be ~260 transactions per 10 min.)
//   Kamino, marginfi, Jupiter Lend  the program's successful signatures since then (getSignaturesForAddress pages),
//                  every transaction decoded up to a cap per run (lib/liqHistory/{kamino,marginfi,jlend}.ts).
//   GMTrade        GMTrade's public indexer: liquidation TradeEvents since then (1 request) + the markets' names
//                  (1 getMultipleAccounts).
// Fail-soft per venue: a venue that fails keeps its events and records the error.
//
// Env: LIQ_FEED_RPC_URL or SOLANA_RPC_URL (optional; never printed). Without them: the public endpoint, paced.
// Flags: --out <dir> (default snapshot-out), --budget-s <seconds> (default 300), --cap <tx per venue per run> (400),
// --first-min <minutes> (first-run window, default 10).
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { rpc, getMultipleAccounts, type RpcOptions } from "../lib/rpc/client";
import { b64ToBytes } from "@kroklabs/core/jupiter/bytes";
import { PERPS_PROGRAM_ID } from "@kroklabs/core/jupiter/constants";
import { POSITION_DISC_B58 } from "@kroklabs/core/jupiter/layout";
import { b58 } from "../lib/data/b58";
import { KLEND_PROGRAM } from "@kroklabs/core/lending/kamino";
import { MARGINFI_PROGRAM } from "@kroklabs/core/lending/marginfi";
import { JLEND_VAULTS_PROGRAM, parseVaultConfig } from "@kroklabs/core/lending/jlend";
import { marketPda } from "@kroklabs/core/gmtrade/wallet";
import { decodeMarket } from "@kroklabs/core/gmtrade/layout";
import { jupiterLiquidations } from "../lib/liqHistory/jupiter";
import { kaminoLiquidations } from "../lib/liqHistory/kamino";
import { marginfiLiquidations } from "../lib/liqHistory/marginfi";
import { jlendLiquidations, jlendRaw } from "../lib/liqHistory/jlend";
import { GMTRADE_INDEXER, gmtradeEvent, gmtradeQuery, type GmTradeEvent } from "../lib/liqHistory/gmtrade";
import type { TxJson } from "../lib/liqHistory/txjson";
import type { LiqEvent, LiqVenue } from "../lib/liqHistory/types";
import { FEED_FILE, addRun, emptyFeed, mergeEvents, parseFeed, toFeedEvent, type FeedEvent, type LiqFeed } from "../lib/liqHistory/feed";
import { SERIES_FILE, addToSeries, parseSeries, seedSeries, type SeriesRun } from "../lib/pulse/series";

const args = process.argv.slice(2);
const arg = (k: string, d: string) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const OUT = path.resolve(arg("--out", "snapshot-out"));
const BUDGET_MS = Number(arg("--budget-s", "300")) * 1000;
const CAP = Number(arg("--cap", "400"));
const SECRET = (process.env.LIQ_FEED_RPC_URL || process.env.SOLANA_RPC_URL || "").trim();
// The public endpoint allows ~40 calls of one method per 10 s per IP (and the map snapshot runs from the same runner
// just before): 400 ms apart, one retry, then the private endpoint when one is configured.
const PUBLIC: RpcOptions = { url: "https://api.mainnet-beta.solana.com", minGapMs: 400, retries: PRIVATE_URL() ? 1 : 4 };
const PRIVATE: RpcOptions | null = PRIVATE_URL() ? { url: SECRET, minGapMs: 60, retries: 3 } : null;
function PRIVATE_URL() {
  return /^https:\/\//.test(SECRET);
}
const T0 = Date.now();
const left = () => BUDGET_MS - (Date.now() - T0);
/** Window of a venue's first run (no state yet); `--first-min` widens it for a local backfill. */
const FIRST_RUN_S = Number(arg("--first-min", "10")) * 60;
const STABLE_USD = new Set([
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
  "USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA", // USDS
  "2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH", // USDG
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo", // PYUSD
  "JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD", // JupUSD
  "USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB", // USD1
]);
const WSOL = "So11111111111111111111111111111111111111112";

function scrub(m: unknown): string {
  let s = String((m as { message?: string })?.message ?? m);
  if (SECRET) s = s.split(SECRET).join("[rpc]");
  return s.replace(/https?:\/\/[^\s"')]+/g, "[url]").replace(/api[-_]?key=[^\s&"]+/gi, "[key]").slice(0, 200);
}
const log = (...a: unknown[]) => console.log(...a.map(scrub));
const readJson = (f: string): unknown => {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch {
    return null;
  }
};
const idOf = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);
const calls: Record<string, number> = {};

/** Public endpoint first (free, paced); the private one when the public refuses. */
async function call<T>(method: string, params: unknown[]): Promise<T> {
  calls[method] = (calls[method] ?? 0) + 1;
  const timeout = method === "getProgramAccounts" ? 90_000 : 20_000;
  try {
    return await rpc<T>(method, params, { ...PUBLIC, signal: AbortSignal.timeout(timeout) });
  } catch (e) {
    if (!PRIVATE) throw e;
    return await rpc<T>(method, params, { ...PRIVATE, signal: AbortSignal.timeout(timeout) });
  }
}
const getTx = (sig: string) => call<TxJson | null>("getTransaction", [sig, { encoding: "json", maxSupportedTransactionVersion: 1, commitment: "confirmed" }]);

/** `n` workers over `items` while time is left; returns how many were processed. */
async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>): Promise<number> {
  let next = 0;
  let done = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length && left() > 5000) {
        const x = items[next++];
        try {
          await fn(x);
          done++;
        } catch {}
      }
    }),
  );
  return done;
}

interface VenueResult { events: { e: LiqEvent; id: string }[]; listed: number; checked: number; from: number; to: number }

// ---- program scans (Kamino, marginfi, Jupiter Lend) ----------------------------------------------------------------

async function scanProgram(program: string, sinceSec: number, nowSec: number, decode: (tx: TxJson, sig: string) => LiqEvent[]): Promise<VenueResult> {
  const sigs: { sig: string; time: number }[] = [];
  let before: string | undefined;
  for (let page = 0; page < 5; page++) {
    const r = await call<{ signature: string; blockTime: number | null; err: unknown }[]>("getSignaturesForAddress", [program, { limit: 1000, commitment: "confirmed", ...(before ? { before } : {}) }]);
    if (!r.length) break;
    for (const s of r) if (s.err === null && s.blockTime !== null && s.blockTime > sinceSec) sigs.push({ sig: s.signature, time: s.blockTime });
    before = r[r.length - 1].signature;
    const oldest = r[r.length - 1].blockTime ?? 0;
    if (oldest <= sinceSec || r.length < 1000) break;
  }
  const pick = sigs.slice(0, CAP); // newest first
  const events: VenueResult["events"] = [];
  const checked = await pool(pick, 4, async (s) => {
    const tx = await getTx(s.sig);
    if (tx) decode(tx, s.sig).forEach((e, i) => events.push({ e, id: idOf(`${s.sig}:${i}`) }));
  });
  const to = sigs.length ? sigs[0].time : nowSec;
  return { events, listed: sigs.length, checked, from: sinceSec, to };
}

// ---- Jupiter Perps: closed positions ---------------------------------------------------------------------------

const OPEN_TIME_AT = 136;
const UPDATE_TIME_AT = 144;
type Sig = { signature: string; blockTime: number | null; err: unknown };

/** Position accounts whose i64 time field at `at` falls in one 256-s window `w` (memcmp on bytes 1..7), with both times. */
async function positionsIn(w: number, at: number, extra: { offset: number; bytes: string }[]) {
  const t = BigInt(w * 256);
  const le = Array.from({ length: 8 }, (_, i) => Number((t >> BigInt(8 * i)) & 0xffn));
  const r = await call<{ pubkey: string; account: { data: [string, string] } }[]>("getProgramAccounts", [
    PERPS_PROGRAM_ID,
    {
      encoding: "base64",
      commitment: "confirmed",
      dataSlice: { offset: OPEN_TIME_AT, length: 16 },
      filters: [{ memcmp: { offset: 0, bytes: POSITION_DISC_B58 } }, { memcmp: { offset: at + 1, bytes: b58(le.slice(1)) } }, ...extra.map((m) => ({ memcmp: m }))],
    },
  ]);
  return r.map((a) => {
    const b = b64ToBytes(a.account.data[0]);
    const dv = new DataView(b.buffer, b.byteOffset, 16);
    return { key: a.pubkey, opened: Number(dv.getBigInt64(0, true)), updated: Number(dv.getBigInt64(8, true)) };
  });
}

// A liquidation leaves the position account with size 0; if the owner opens it again before the next run, it has a new
// openTime instead. So per 256-s window: closed accounts (size 0, updateTime in the window) and re-opened ones
// (openTime in the window); for each, its successful transactions since the last run (before the re-open) are decoded.
async function scanJupiter(sinceSec: number, nowSec: number): Promise<VenueResult> {
  const first = Math.floor(sinceSec / 256);
  const last = Math.floor(nowSec / 256);
  const windows: number[] = [];
  const maxWindows = Math.max(16, Math.ceil(FIRST_RUN_S / 256) + 1);
  for (let w = Math.max(first, last - maxWindows + 1); w <= last; w++) windows.push(w); // ~68 min back at most (more with --first-min)
  const from = Math.max(sinceSec, windows[0] * 256);
  const touched = new Map<string, { until: number }>();
  for (const w of windows) {
    for (const p of await positionsIn(w, UPDATE_TIME_AT, [{ offset: 161, bytes: "11111111" }])) // sizeUsd = 0
      if (p.updated > from && p.updated <= nowSec) touched.set(p.key, { until: nowSec + 1 });
    for (const p of await positionsIn(w, OPEN_TIME_AT, []))
      if (p.opened > from && p.opened <= nowSec && !touched.has(p.key)) touched.set(p.key, { until: p.opened });
  }
  const events: VenueResult["events"] = [];
  const seen = new Set<string>();
  const list = [...touched];
  const checked = await pool(list, 4, async ([key, { until }]) => {
    const s = await call<Sig[]>("getSignaturesForAddress", [key, { limit: 8, commitment: "confirmed" }]);
    for (const x of s) {
      if (x.err !== null || x.blockTime === null || x.blockTime <= from || x.blockTime >= until || seen.has(x.signature)) continue;
      seen.add(x.signature);
      const tx = await getTx(x.signature);
      if (tx) jupiterLiquidations(tx, x.signature).filter((e) => e.account === key).forEach((e, i) => events.push({ e, id: idOf(`${x.signature}:${i}`) }));
    }
  });
  return { events, listed: list.length, checked, from, to: nowSec };
}

// ---- GMTrade: the indexer ----------------------------------------------------------------------------------------

async function scanGmtrade(sinceSec: number, nowSec: number): Promise<VenueResult> {
  calls.gmtradeIndexer = (calls.gmtradeIndexer ?? 0) + 1;
  const r = await fetch(GMTRADE_INDEXER, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: gmtradeQuery({ limit: 200, sinceIso: new Date((sinceSec + 1) * 1000).toISOString() }),
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw new Error(`GMTrade indexer HTTP ${r.status}`);
  const rows = ((await r.json()) as { data?: { tradeEvents?: GmTradeEvent[] } }).data?.tradeEvents;
  if (!Array.isArray(rows)) throw new Error("GMTrade indexer: unexpected answer");
  const tokens = [...new Set(rows.map((x) => x.marketToken))];
  const names = new Map<string, string>();
  if (tokens.length) {
    const keys = tokens.map(marketPda);
    calls.getMultipleAccounts = (calls.getMultipleAccounts ?? 0) + 1;
    const { data } = await getMultipleAccounts(keys, PRIVATE ?? PUBLIC);
    data.forEach((b, i) => {
      try {
        if (b) names.set(tokens[i], decodeMarket(keys[i], b).name);
      } catch {}
    });
  }
  const events = rows
    .map((x) => ({ x, e: gmtradeEvent(x, (t) => names.get(t)) }))
    .filter((y): y is { x: GmTradeEvent; e: LiqEvent } => !!y.e && y.e.time > sinceSec)
    .map(({ x, e }) => ({ e, id: idOf(`gmtrade:${x.id}`) }));
  return { events, listed: rows.length, checked: rows.length, from: sinceSec, to: events.length ? Math.max(...events.map((y) => y.e.time)) : nowSec };
}

// ---- main ---------------------------------------------------------------------------------------------------------

async function main() {
  const file = path.join(OUT, FEED_FILE);
  const prev: LiqFeed = parseFeed(readJson(file)) ?? emptyFeed();
  const nowSec = Math.floor(Date.now() / 1000) - 15; // confirmed lags a few seconds
  // From where the last run stopped (at most 6 h back); the first run reads the last 10 min.
  const sinceOf = (v: LiqVenue) => {
    const s = prev.venues[v]?.scannedTo;
    return s ? Math.max(s, nowSec - 6 * 3600) : nowSec - FIRST_RUN_S;
  };

  // Jupiter Lend context: vault penalties (read once per run for the vaults seen) and USD prices of debt tokens.
  const lending = readJson(path.join(OUT, "lending-SOL.json")) as { mark?: number; generatedAt?: string } | null; // mark = the protocols' own on-chain SOL price
  const solUsd = lending?.mark && lending.generatedAt && Date.now() - Date.parse(lending.generatedAt) < 6 * 3600e3 ? lending.mark : undefined;
  const penalties = new Map<string, number>();
  const jlendDecode = async (txs: { tx: TxJson; sig: string }[]) => {
    const need = [...new Set(txs.flatMap(({ tx }) => jlendRaw(tx).map((r) => r.vaultConfig)))].filter((k) => !penalties.has(k));
    if (need.length) {
      calls.getMultipleAccounts = (calls.getMultipleAccounts ?? 0) + 1;
      const { data } = await getMultipleAccounts(need, PRIVATE ?? PUBLIC);
      data.forEach((b, i) => b && penalties.set(need[i], parseVaultConfig(b).liquidationPenalty));
    }
  };
  const usd = (mint: string) => (STABLE_USD.has(mint) ? 1 : mint === WSOL ? solUsd : undefined);

  const jobs: [LiqVenue, () => Promise<VenueResult>][] = [
    ["jupiter", () => scanJupiter(sinceOf("jupiter"), nowSec)],
    ["gmtrade", () => scanGmtrade(sinceOf("gmtrade"), nowSec)],
    ["marginfi", () => scanProgram(MARGINFI_PROGRAM, sinceOf("marginfi"), nowSec, marginfiLiquidations)],
    [
      "jlend",
      async () => {
        const seen: { tx: TxJson; sig: string }[] = [];
        const r = await scanProgram(JLEND_VAULTS_PROGRAM, sinceOf("jlend"), nowSec, (tx, sig) => (jlendRaw(tx).length ? (seen.push({ tx, sig }), []) : []));
        await jlendDecode(seen);
        for (const { tx, sig } of seen) jlendLiquidations(tx, { penalty: (k) => penalties.get(k), usd }).forEach((e, i) => r.events.push({ e, id: idOf(`${sig}:${i}`) }));
        return r;
      },
    ],
    ["kamino", () => scanProgram(KLEND_PROGRAM, sinceOf("kamino"), nowSec, kaminoLiquidations)],
  ];

  const feed: LiqFeed = { ...prev, venues: { ...prev.venues } };
  const add: FeedEvent[] = [];
  const runsNow: SeriesRun[] = [];
  for (const [venue, job] of jobs) {
    if (left() < 15000) {
      log(`${venue}: skipped, time budget used`);
      continue;
    }
    const t = Date.now();
    log(`${venue}: reading`);
    try {
      const r = await job();
      for (const { e, id } of r.events) add.push(toFeedEvent(e, id));
      runsNow.push({ venue, from: r.from, to: r.to });
      feed.venues[venue] = addRun(prev.venues[venue], { at: nowSec, from: r.from, to: r.to, listed: r.listed, checked: r.checked }, r.to);
      log(`${venue}: ${r.events.length} liquidations; listed ${r.listed}, decoded ${r.checked} (${((Date.now() - t) / 1000).toFixed(1)} s)`);
    } catch (e) {
      const v = prev.venues[venue];
      feed.venues[venue] = { scannedTo: v?.scannedTo ?? 0, runs: v?.runs ?? [], error: scrub(e) };
      log(`${venue}: failed (${scrub(e)}); keeping its previous events`);
    }
  }
  feed.events = mergeEvents(prev.events, add, nowSec);
  feed.generatedAt = new Date().toISOString();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(feed) + "\n");
  // 10-min totals for the market pulse (lib/pulse/series.ts): every new event counted before the feed's per-venue
  // cap drops it; the first run starts from what the feed already holds.
  const seriesPath = path.join(OUT, SERIES_FILE);
  const prevSeries = parseSeries(readJson(seriesPath));
  const series = prevSeries ? addToSeries(prevSeries, add, runsNow, nowSec, feed.generatedAt) : addToSeries(seedSeries(prev, nowSec, feed.generatedAt), add, runsNow, nowSec, feed.generatedAt);
  fs.writeFileSync(seriesPath, JSON.stringify(series) + "\n");
  log(`feed: ${feed.events.length} events kept, ${add.length} new; series ${series.cov.length} buckets; calls ${JSON.stringify(calls)}; ${((Date.now() - T0) / 1000).toFixed(1)} s`);
}

main().catch((e) => {
  log(`liq-feed failed: ${scrub(e)}`);
  process.exit(1);
});

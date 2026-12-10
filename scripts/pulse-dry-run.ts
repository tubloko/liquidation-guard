// Market pulse dry run: replays the pulse level and the owner-ping rules (lib/pulse/model.ts, lib/pulse/ping.ts) over
// recorded data, every 10 minutes, and prints when the ping would have fired. Sends nothing.
//
//   npx tsx scripts/pulse-dry-run.ts --rows <dir with history/<M>-<day>.json files> --from 2026-12-04T00:00Z --to 2026-12-06T00:00Z
//     [--series <liquidations/series.json>]   recorded liquidation totals (after the release)
//     [--feed <liquidations/recent.json>]     the feed alone (no series): totals without a baseline
//     [--oi-proxy]                            no series for those days: stand in "liquidated" by the drop of Jupiter
//                                             Perps open interest on the losing side in each 10-min step (longs while
//                                             the mark falls, shorts while it rises); includes voluntary closes
//     [--maps <dir with map-<M>.json>]        current maps for the nearest wall
//     [--cooldown-h 4] [--fixture <ISO time> <out.json>] (writes the pulse at that time, for screenshots)
import fs from "node:fs";
import path from "node:path";
import { parseRows, type HistoryRow } from "../lib/data/history";
import { isMarketMap, type MarketMap } from "@kroklabs/core/map/schema";
import { parseFeed } from "../lib/liqHistory/feed";
import { computePulse, severity, type Pulse } from "../lib/pulse/model";
import { BUCKET_S, parseSeries, PULSE_MARKETS, SCOPES, type LiqSeries, type PulseMarket } from "../lib/pulse/series";
import { INITIAL_PING, pingMessage, stepPing, type PingState } from "../lib/pulse/ping";

const args = process.argv.slice(2);
const arg = (k: string, d = "") => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const ROWS = arg("--rows");
const FROM = Date.parse(arg("--from"));
const TO = Date.parse(arg("--to"));
const COOLDOWN = Number(arg("--cooldown-h", "4")) * 3_600_000;
if (!ROWS || !Number.isFinite(FROM) || !Number.isFinite(TO)) {
  console.error("usage: --rows <dir> --from <ISO> --to <ISO> [--series f] [--oi-proxy] [--maps dir] [--fixture <ISO> <out>]");
  process.exit(2);
}

const rows = {} as Record<PulseMarket, HistoryRow[]>;
for (const m of PULSE_MARKETS) {
  rows[m] = fs
    .readdirSync(ROWS)
    .filter((f) => f.startsWith(`${m}-`) && f.endsWith(".json"))
    .sort()
    .flatMap((f) => parseRows(JSON.parse(fs.readFileSync(path.join(ROWS, f), "utf8"))) ?? []);
}
const maps = {} as Record<PulseMarket, MarketMap | null>;
for (const m of PULSE_MARKETS) {
  const f = arg("--maps") && path.join(arg("--maps"), `map-${m}.json`);
  const x = f && fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : null;
  maps[m] = isMarketMap(x) ? x : null;
}

/** The open-interest proxy as a series (every bucket with rows counts as read). */
function oiProxySeries(): LiqSeries {
  const usd = new Map<number, Record<string, number>>();
  for (const m of PULSE_MARKETS) {
    const r = rows[m];
    for (let i = 1; i < r.length; i++) {
      const a = r[i - 1], b = r[i];
      if (Date.parse(b.t) - Date.parse(a.t) > 30 * 60_000) continue;
      const drop = b.mark < a.mark ? Math.max(0, a.long.usd - b.long.usd) : b.mark > a.mark ? Math.max(0, a.short.usd - b.short.usd) : 0;
      const k = Math.floor(Date.parse(b.t) / 1000 / BUCKET_S) * BUCKET_S;
      const o = usd.get(k) ?? { all: 0, SOL: 0, BTC: 0, ETH: 0, rows: 0 };
      o[m] += drop;
      o.all += drop;
      o.rows++;
      usd.set(k, o);
    }
  }
  const keys = [...usd.keys()].sort((a, b) => a - b);
  const start = keys[0], len = (keys.at(-1)! - start) / BUCKET_S + 1;
  const s: LiqSeries = {
    version: 1,
    generatedAt: new Date().toISOString(),
    bucketS: BUCKET_S,
    start,
    cov: new Array(len).fill(0),
    n: Object.fromEntries(SCOPES.map((k) => [k, new Array(len).fill(0)])) as LiqSeries["n"],
    usd: Object.fromEntries(SCOPES.map((k) => [k, new Array(len).fill(0)])) as LiqSeries["usd"],
    recent: [],
  };
  for (const [k, o] of usd) {
    const i = (k - start) / BUCKET_S;
    s.cov[i] = 1;
    for (const sc of SCOPES) s.usd[sc][i] = Math.round(o[sc]);
  }
  return s;
}

/** The series as it stood at `t` (buckets after t's bucket cut off). */
function seriesAt(s: LiqSeries, tS: number): LiqSeries {
  const n = Math.max(0, Math.min(s.cov.length, Math.floor((tS - s.start) / BUCKET_S) + 1));
  return { ...s, cov: s.cov.slice(0, n), n: Object.fromEntries(SCOPES.map((k) => [k, s.n[k].slice(0, n)])) as LiqSeries["n"], usd: Object.fromEntries(SCOPES.map((k) => [k, s.usd[k].slice(0, n)])) as LiqSeries["usd"] };
}

const series = arg("--series") ? parseSeries(JSON.parse(fs.readFileSync(arg("--series"), "utf8"))) : args.includes("--oi-proxy") ? oiProxySeries() : null;
const feed = arg("--feed") ? parseFeed(JSON.parse(fs.readFileSync(arg("--feed"), "utf8"))) : null;
const pulseAt = (t: number): Pulse =>
  computePulse({
    nowMs: t,
    feed,
    series: series ? seriesAt(series, Math.floor(t / 1000)) : null,
    rows: Object.fromEntries(PULSE_MARKETS.map((m) => [m, rows[m].filter((r) => Date.parse(r.t) <= t)])),
    maps: Object.fromEntries(PULSE_MARKETS.map((m) => [m, maps[m] && Date.parse(maps[m]!.generatedAt) <= t ? maps[m] : null])),
  });

const fx = args.indexOf("--fixture");
if (fx > -1) {
  const t = Date.parse(args[fx + 1]);
  fs.writeFileSync(args[fx + 2], JSON.stringify(pulseAt(t), null, 2));
  console.log(`fixture ${args[fx + 2]}: ${JSON.stringify(pulseAt(t).level)} ${pulseAt(t).reason}`);
  process.exit(0);
}

let st: PingState = { ...INITIAL_PING };
const minutes: Record<string, number> = { calm: 0, active: 0, hot: 0, none: 0 };
let last: string | null = null;
const changes: string[] = [];
const fires: { at: string; reason: string; message: string }[] = [];
for (let t = Math.floor(FROM / 600_000) * 600_000; t <= TO; t += 600_000) {
  const p = pulseAt(t);
  minutes[p.level ?? "none"] += 10;
  if (p.level !== last) changes.push(`${new Date(t).toISOString().slice(0, 16)}Z  ${(p.level ?? "no data").padEnd(6)}  ${p.reason}`);
  last = p.level;
  const r = stepPing(st, p.level, t, COOLDOWN, severity(p));
  st = r.next;
  if (r.fire) fires.push({ at: new Date(t).toISOString().slice(0, 16) + "Z", reason: `${r.bigger ? "[bigger wave] " : ""}${p.reason} (severity ${severity(p).toFixed(1)})`, message: pingMessage(p, "https://kroklabs.com", r.bigger) });
}
console.log(`liquidations: ${arg("--series") ? "recorded series" : args.includes("--oi-proxy") ? "open-interest proxy" : feed ? "feed only" : "none (price only)"}; cool-down ${COOLDOWN / 3_600_000} h`);
console.log(`hours: calm ${(minutes.calm / 60).toFixed(1)}, active ${(minutes.active / 60).toFixed(1)}, hot ${(minutes.hot / 60).toFixed(1)}, no data ${(minutes.none / 60).toFixed(1)}`);
console.log("\nlevel changes:");
for (const c of changes) console.log("  " + c);
console.log(`\nping would fire ${fires.length}×:`);
for (const f of fires) console.log(`  ${f.at}  ${f.reason}`);
if (fires[0]) console.log(`\nfirst message:\n${fires[0].message}`);

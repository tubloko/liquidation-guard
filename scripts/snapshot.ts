// Market liquidation map collector. Run by .github/workflows/snapshot.yml every 10 min (and locally with
// `npm run snapshot -- --out public/data --no-history` to refresh the bundled fallback).
//
// For each market (SOL, ETH, BTC) and each collateral custody it runs one getProgramAccounts with memcmp filters
// (Position discriminator, custody @72, collateralCustody @104) and dataSlice 152..201, computes every open
// position's exact liquidation price with the same code the app uses, and writes aggregated price buckets.
// Output never contains owner or position addresses. Fail-soft: a market that fails keeps its last good file.
//
// Env: SOLANA_RPC_URL (optional; never printed). Without it: the public mainnet endpoint, paced.
import fs from "node:fs";
import path from "node:path";
import { CUSTODIES, CUSTODY_SYMBOLS, MARKETS, PERPS_PROGRAM_ID, STABLES, type CustodySymbol, type MarketSymbol } from "@kroklabs/core/jupiter/constants";
import { CORE_SLICE, POSITION_DISC_B58, decodeCustody, decodePositionCore, type Custody, type PositionCore } from "@kroklabs/core/jupiter/layout";
import { b64ToBytes } from "@kroklabs/core/jupiter/bytes";
import { getMultipleAccounts, rpc } from "../lib/rpc/client";
import { liquidationPrice } from "@kroklabs/core/risk-core/jupiterMath";
import { aggregate, type LiqPoint } from "../lib/data/aggregate";
import { isMapIndex, MAP_SCHEMA, type MapIndex, type MarketMap } from "@kroklabs/core/map/schema";
import { fetchMark } from "../lib/jupiter/prices";
import { b58 } from "../lib/data/b58";
import { addHourlyMap, addIndexDay } from "../lib/data/history";

const args = process.argv.slice(2);
const outArg = args.indexOf("--out");
const OUT = path.resolve(outArg >= 0 ? args[outArg + 1] : "snapshot-out");
const HISTORY = !args.includes("--no-history");
const SECRET = process.env.SOLANA_RPC_URL?.trim();
const PUBLIC = { url: "https://api.mainnet-beta.solana.com", minGapMs: 1200, retries: 5 };
const PRIVATE = SECRET ? { url: SECRET, minGapMs: 250, retries: 5 } : null;
// Scans go to the public endpoint first: measured 2026-12-02, it answers the open-time slices in ~3 min for all three
// markets, while the private endpoint took 3-5 min per market. The private endpoint covers slices the public refuses.
const RPC = PUBLIC;

function scrub(m: unknown): string {
  let s = String((m as { message?: string })?.message ?? m);
  if (SECRET) s = s.split(SECRET).join("[rpc]");
  return s.replace(/https?:\/\/[^\s"')]+/g, "[url]").replace(/api[-_]?key=[^\s&"]+/gi, "[key]").slice(0, 300);
}
const log = (...a: unknown[]) => console.log(...a.map(scrub));

function readJson(f: string): any {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch {
    return null;
  }
}
function writeJson(f: string, obj: unknown) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(obj) + "\n");
}

const OPEN_TIME_HI = 139; // Position.openTime is an i64 at 136; its 4th byte steps every 2^24 s (~194 days)
let scanCalls = 0;

async function gpa(market: MarketSymbol, collateral: CustodySymbol, extra: { offset: number; bytes: string }[]) {
  scanCalls++;
  const params = [
    PERPS_PROGRAM_ID,
    {
      encoding: "base64",
      commitment: "confirmed",
      dataSlice: CORE_SLICE,
      filters: [
        { memcmp: { offset: 0, bytes: POSITION_DISC_B58 } },
        { memcmp: { offset: 72, bytes: CUSTODIES[market] } },
        { memcmp: { offset: 104, bytes: CUSTODIES[collateral] } },
        ...extra.map((m) => ({ memcmp: m })),
      ],
    },
  ];
  try {
    return (await rpc("getProgramAccounts", params, { ...PUBLIC, retries: 2 })) as { account: { data: [string, string] } }[];
  } catch (e) {
    if (!PRIVATE) throw e;
    log(`public endpoint refused a slice (${scrub(e)}); trying the private one`);
    return (await rpc("getProgramAccounts", params, { ...PRIVATE, retries: 1 })) as { account: { data: [string, string] } }[];
  }
}

/** One custody pair, split by the open time's high byte (closed positions keep their open time, so the split is
 *  exact and every account lands in exactly one slice). A slice that is still refused is split again by the next
 *  byte (256 × ~18 h). Slices with no possible open position (openTime high byte 0 = never opened) are skipped. */
async function scanPair(market: MarketSymbol, collateral: CustodySymbol): Promise<{ cores: PositionCore[]; scanned: number }> {
  const nowHi = Math.floor(Date.now() / 1000 / 2 ** 24);
  const cores: PositionCore[] = [];
  let scanned = 0;
  const take = (res: { account: { data: [string, string] } }[]) => {
    scanned += res.length;
    for (const a of res) {
      const c = decodePositionCore(b64ToBytes(a.account.data[0]));
      if (c.sizeUsd > 0n) cores.push(c);
    }
  };
  for (let hi = 0x60; hi <= nowHi; hi++) {
    try {
      take(await gpa(market, collateral, [{ offset: OPEN_TIME_HI, bytes: b58([hi]) }]));
    } catch {
      for (let lo = 0; lo < 256; lo++) take(await gpa(market, collateral, [{ offset: OPEN_TIME_HI - 1, bytes: b58([lo, hi]) }]));
    }
  }
  return { cores, scanned };
}

async function main() {
  const t0 = Date.now();
  fs.mkdirSync(OUT, { recursive: true });
  const prevIndex = readJson(path.join(OUT, "index.json"));
  const index: MapIndex = isMapIndex(prevIndex)
    ? prevIndex
    : { schema: MAP_SCHEMA, generatedAt: "", slot: 0, markets: {}, custodySamples: {} };

  const { slot, data } = await getMultipleAccounts(CUSTODY_SYMBOLS.map((s) => CUSTODIES[s]), PRIVATE ?? RPC).catch(() =>
    getMultipleAccounts(CUSTODY_SYMBOLS.map((s) => CUSTODIES[s]), PUBLIC),
  );
  const nowSec = BigInt(Math.floor(Date.now() / 1000));
  const custodies: Partial<Record<CustodySymbol, Custody>> = {};
  CUSTODY_SYMBOLS.forEach((s, i) => {
    const d = data[i];
    if (!d) return;
    const c = decodeCustody(d);
    custodies[s] = c;
    index.custodySamples[s] = { cum: c.fundingRateState.cumulativeInterestRate.toString(), t: Number(c.fundingRateState.lastUpdate) };
  });
  const generatedAt = new Date().toISOString();
  const daysFile = path.join(OUT, "history", "days.json");
  let days: unknown = HISTORY ? readJson(daysFile) : null;
  let ok = 0;
  for (const market of MARKETS) {
    try {
      const custody = custodies[market];
      if (!custody) throw new Error(`custody ${market} missing`);
      const points: LiqPoint[] = [];
      let scanned = 0;
      for (const collateral of [market, ...STABLES] as CustodySymbol[]) {
        const cc = custodies[collateral];
        if (!cc) continue;
        const { cores, scanned: n } = await scanPair(market, collateral);
        scanned += n;
        for (const p of cores) {
          // longs use the market custody as collateral, shorts a stable; skip anything else
          if ((p.side === "long") !== (collateral === market)) continue;
          const liq = liquidationPrice(p, custody, cc, { nowSec }).liquidationPrice;
          points.push({ side: p.side, liq: Number(liq) / 1e6, sizeUsd: Number(p.sizeUsd) / 1e6, collateralUsd: Number(p.collateralUsd) / 1e6 });
        }
      }
      let mark: number;
      try {
        mark = await fetchMark(market);
      } catch {
        const prev = index.markets[market]?.mark;
        if (!prev) throw new Error(`no mark price for ${market}`);
        mark = prev;
        log(`${market}: mark API failed, reusing previous mark`);
      }
      const map: MarketMap = aggregate(market, points, mark, { generatedAt, slot, scannedAccounts: scanned });
      const file = `map-${market}.json`;
      writeJson(path.join(OUT, file), map);
      index.markets[market] = { file, mark, long: map.totals.long, short: map.totals.short };
      if (HISTORY) {
        const day = generatedAt.slice(0, 10);
        const hf = path.join(OUT, "history", `${market}-${day}.json`);
        const rows = readJson(hf) ?? [];
        rows.push({ t: generatedAt, slot, mark, long: map.totals.long, short: map.totals.short });
        writeJson(hf, rows);
        // 2026-12-09: the full map once per UTC hour (map history and replay on /map) + the days index. New files only;
        // the row file above keeps its format.
        const mf = path.join(OUT, "history", "maps", `${market}-${day}.json`);
        const hourly = addHourlyMap(readJson(mf), map);
        if (hourly) writeJson(mf, hourly);
        days = addIndexDay(addIndexDay(days, market, "rows", day, generatedAt), market, "maps", day, generatedAt);
      }
      log(`${market}: ${map.totals.long.n} longs ($${map.totals.long.usd}), ${map.totals.short.n} shorts ($${map.totals.short.usd}); scanned ${scanned}`);
      ok++;
    } catch (e) {
      log(`${market}: FAILED, keeping last good file: ${scrub(e)}`);
    }
  }
  if (HISTORY && days) writeJson(daysFile, days);
  index.generatedAt = generatedAt;
  index.slot = slot;
  writeJson(path.join(OUT, "index.json"), index);
  log(`done: ${ok}/${MARKETS.length} markets, ${scanCalls} scans, in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  if (ok === 0) process.exit(1);
}

main().catch((e) => {
  log(`fatal: ${scrub(e)}`);
  process.exit(1);
});

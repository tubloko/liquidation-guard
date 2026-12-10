// One-shot backfill of the hourly map history (history/maps/, history/days.json; lib/data/history.ts) from the `data`
// branch's own commits: every snapshot commit holds that run's map-<MARKET>.json, so the first map of each UTC hour
// since the branch began can be recovered without any chain read. Idempotent: hours already in a file are kept, the
// rest are added; running it again after the collector has started writing hourly maps only fills the gap before.
//
//   git clone --single-branch --branch data <repo url> data-branch
//   npx tsx scripts/history-backfill.ts --repo data-branch
//   (review, then commit and push the new history/ files on the data branch)
//
// Reads git objects only (git log + git cat-file); writes only under <repo>/history/. Aggregates only, as the source.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { addHourlyMap, addIndexDay, isDay, parseMapDay, type MapDay } from "../lib/data/history";
import { isMarketMap, type MarketMap } from "@kroklabs/core/map/schema";

const args = process.argv.slice(2);
const arg = (k: string) => (args.indexOf(k) >= 0 ? args[args.indexOf(k) + 1] : undefined);
const REPO = path.resolve(arg("--repo") ?? "data-branch");
const MARKETS = (arg("--markets") ?? "SOL,BTC,ETH").split(",");
const git = (a: string[], input?: string) => execFileSync("git", ["-C", REPO, ...a], { input, maxBuffer: 1 << 30 });

function readJson(f: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch {
    return null;
  }
}
const writeJson = (f: string, x: unknown) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(x) + "\n");
};

/** Every committed version of `file`, oldest first, read with one `git cat-file --batch`. */
function versions(file: string): unknown[] {
  const shas = git(["log", "--reverse", "--format=%H", "--", file]).toString().split("\n").filter(Boolean);
  if (!shas.length) return [];
  const out = git(["cat-file", "--batch"], shas.map((s) => `${s}:${file}`).join("\n") + "\n");
  const res: unknown[] = [];
  let i = 0;
  while (i < out.length) {
    const nl = out.indexOf(10, i);
    const header = out.subarray(i, nl).toString();
    const m = /^\S+ blob (\d+)$/.exec(header);
    if (!m) {
      i = nl + 1; // "<sha>:<file> missing"
      continue;
    }
    const size = Number(m[1]);
    try {
      res.push(JSON.parse(out.subarray(nl + 1, nl + 1 + size).toString()));
    } catch {
      /* a corrupt version is skipped */
    }
    i = nl + 1 + size + 1;
  }
  return res;
}

const daysFile = path.join(REPO, "history", "days.json");
let days: unknown = readJson(daysFile);
const now = new Date().toISOString();
for (const market of MARKETS) {
  const docs = new Map<string, MapDay>();
  const load = (day: string) => docs.get(day) ?? parseMapDay(readJson(path.join(REPO, "history", "maps", `${market}-${day}.json`)));
  let added = 0;
  for (const v of versions(`map-${market}.json`)) {
    if (!isMarketMap(v) || v.market !== market || !Number.isFinite(Date.parse(v.generatedAt))) continue;
    const day = (v as MarketMap).generatedAt.slice(0, 10);
    const cur = load(day);
    const next = addHourlyMap(cur, v);
    if (next) {
      docs.set(day, next);
      added++;
    } else if (cur && !docs.has(day)) docs.set(day, cur);
  }
  for (const [day, doc] of docs) {
    writeJson(path.join(REPO, "history", "maps", `${market}-${day}.json`), doc);
    days = addIndexDay(days, market, "maps", day, now);
  }
  // days that already had an hourly file stay listed
  for (const f of fs.existsSync(path.join(REPO, "history", "maps")) ? fs.readdirSync(path.join(REPO, "history", "maps")) : []) {
    const d = f.slice(market.length + 1, -5);
    if (f.startsWith(`${market}-`) && f.endsWith(".json") && isDay(d)) days = addIndexDay(days, market, "maps", d, now);
  }
  for (const f of fs.readdirSync(path.join(REPO, "history"))) {
    const d = f.slice(market.length + 1, -5);
    if (f.startsWith(`${market}-`) && f.endsWith(".json") && isDay(d)) days = addIndexDay(days, market, "rows", d, now);
  }
  console.log(`${market}: ${added} hourly maps added over ${docs.size} days`);
}
if (days) writeJson(daysFile, days);

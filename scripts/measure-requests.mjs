// Mark-price requests (Jupiter market-stats) per minute of an open tab, per page and screen width, counted in the
// locally installed Chrome over a real minute after the page settled.
//   npm run build && DESIGN_PREVIEW=1 npm run start -- --port 3201
//   node scripts/measure-requests.mjs --wallet <address> [--base http://localhost:3201] [--seconds 60]
import { chromium } from "playwright-core";

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > -1 ? process.argv[i + 1] : d;
};
const BASE = arg("base", "http://localhost:3201");
const SECONDS = Number(arg("seconds", 60));
const WALLET = arg("wallet");
if (!WALLET) {
  console.error("pass --wallet <address> (a synthetic one: see scripts/waterline-screenshots.mjs)");
  process.exit(2);
}
const CASES = [
  { name: "landing, 1440 (hero map + header ticker)", path: "/", width: 1440 },
  { name: "landing, 375 (hero map)", path: "/", width: 375 },
  { name: "cockpit, wallet without positions, 1440", path: `/w/${WALLET}`, width: 1440 },
  { name: "cockpit, wallet without positions, 375", path: `/w/${WALLET}`, width: 375 },
  { name: "cockpit, empty watchlist, 375", path: "/wallets", width: 375 },
  { name: "cockpit, empty watchlist, 1440 (header ticker only)", path: "/wallets", width: 1440 },
  { name: "map SOL, 1440", path: "/map/SOL", width: 1440 },
  { name: "board story: positions in SOL, BTC and ETH, 1440", path: "/design/board?rows=20", width: 1440 },
];
const browser = await chromium.launch({ channel: "chrome", headless: true });
const out = await Promise.all(
  CASES.map(async (c) => {
    const ctx = await browser.newContext({ viewport: { width: c.width, height: 900 } });
    const page = await ctx.newPage();
    const seen = [];
    page.on("request", (r) => r.url().includes("/market-stats") && seen.push(Date.now()));
    await page.goto(BASE + c.path, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(8000); // first reads and late subscriptions
    const t0 = Date.now();
    await page.waitForTimeout(SECONDS * 1000);
    const n = seen.filter((t) => t >= t0).length;
    await ctx.close();
    return { page: c.name, markRequests: n, perMinute: +((n / SECONDS) * 60).toFixed(1) };
  }),
);
await browser.close();
console.log(JSON.stringify({ seconds: SECONDS, results: out }, null, 2));

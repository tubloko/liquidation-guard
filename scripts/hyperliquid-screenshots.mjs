// Hyperliquid screenshots and an in-app accuracy check (docs/hyperliquid.md "In the app") in the locally installed
// Chrome (playwright-core, no browser download). For one public Hyperliquid account with open positions:
//   - the board at 1440 px and the phone view at 390 px, dark theme;
//   - each Hyperliquid row's liquidation price and distance as the app shows them, next to Hyperliquid's API values
//     read in the same minute (printed as a Markdown table, the account shown as W1);
//   - nothing overflows horizontally; no request goes to /api/rpc for an EVM account.
//
//   npm run build && npm run start -- --port 3312
//   node scripts/hyperliquid-screenshots.mjs --wallet 0x… --out <dir outside the repo> [--base http://localhost:3312]
//
// No wallet address is kept in this file or printed.
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > -1 ? process.argv[i + 1] : d;
};
const BASE = arg("base", "http://localhost:3312");
const WALLET = arg("wallet")?.toLowerCase();
if (!WALLET || !/^0x[0-9a-f]{40}$/.test(WALLET)) {
  console.error("pass --wallet 0x… (a public Hyperliquid account with open positions)");
  process.exit(2);
}
// The screenshots show a real public account's address: they go to a folder outside the repo, never into docs/.
const OUT = arg("out");
if (!OUT) {
  console.error("pass --out <folder outside the repo>");
  process.exit(2);
}
mkdirSync(OUT, { recursive: true });
const IPHONE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const problems = [];
const note = (m) => (problems.push(m), console.error(`  ✗ ${m}`));

const browser = await chromium.launch({ channel: "chrome", headless: true });
async function context(opts) {
  const ctx = await browser.newContext({ colorScheme: "dark", reducedMotion: "reduce", ...opts });
  await ctx.addInitScript(() => {
    try {
      localStorage.setItem("lg:theme", "dark");
    } catch {}
  });
  return ctx;
}
const rpcCalls = [];
const watch = (page) => page.on("request", (r) => r.url().includes("/api/rpc") && rpcCalls.push(r.url()));

// ---- desktop board ------------------------------------------------------------------------------------------------
{
  const ctx = await context({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  watch(page);
  // The answers the page itself received (by dex), to compare the rendered rows with exactly what they were made from.
  const received = {};
  page.on("response", async (r) => {
    if (!r.url().startsWith("https://api.hyperliquid.xyz/info")) return;
    try {
      const body = JSON.parse(r.request().postData() ?? "{}");
      if (body.type === "clearinghouseState") received[body.dex ?? ""] = { at: Date.now(), json: await r.json() };
    } catch {}
  });
  // Mixed case on purpose: the page must redirect to the lowercase address.
  await page.goto(`${BASE}/w/${WALLET.replace(/[a-f]/g, (c) => c.toUpperCase()).replace(/^0X/, "0x")}`, { waitUntil: "domcontentloaded" });
  if (!page.url().endsWith(`/w/${WALLET}`)) note(`mixed-case address was not redirected to lowercase (${page.url().slice(-12)})`);
  await page.waitForSelector('tr[data-position*="|hl:"]', { timeout: 45_000 }).catch(() => note("no Hyperliquid row appeared"));
  await page.waitForTimeout(2500);
  for (const id of ["whatif", "jup", "phx", "gmt", "borrow"]) if (await page.$(`[data-card="${id}"]`)) note(`Solana card ${id} shown for an EVM wallet`);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (overflow > 0) note(`desktop overflows by ${overflow}px`);
  await page.screenshot({ path: `${OUT}/board-1440-dark.png`, fullPage: false });
  await page.locator('tr[data-position*="|hl:"]').first().scrollIntoViewIfNeeded();
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${OUT}/positions-1440-dark.png`, fullPage: false });
  await page.screenshot({ path: `${OUT}/board-1440-dark-full.png`, fullPage: true });

  // In-app values vs the answer they were made from, and vs a fresh API read (drift over the seconds since).
  const snapshot = Object.fromEntries(Object.values(received).flatMap((x) => x.json.assetPositions.map((ap) => [ap.position.coin, ap.position])));
  const shown = await page.$$eval('tr[data-position*="|hl:"]', (trs) =>
    trs.map((tr) => {
      const cell = (l) => tr.querySelector(`[data-l="${l}"]`)?.textContent?.trim() ?? "";
      return { id: tr.getAttribute("data-position").split("|")[1], state: tr.getAttribute("data-state"), liq: cell("Liq. price"), dist: tr.querySelector('[data-l="Distance"] .num')?.textContent?.trim() ?? "", mark: cell("Entry · Mark") };
    }),
  );
  const api = async (dex) => (await fetch("https://api.hyperliquid.xyz/info", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(dex ? { type: "clearinghouseState", user: WALLET, dex } : { type: "clearinghouseState", user: WALLET }) })).json();
  const dexes = [...new Set(shown.map((s) => (s.id.split(":").length === 3 ? s.id.split(":")[1] : "")))];
  const byCoin = {};
  for (const d of dexes) for (const ap of (await api(d)).assetPositions) byCoin[ap.position.coin] = ap.position;
  const dist = (p) => {
    const sz = Math.abs(Number(p.szi)), mark = Number(p.positionValue) / sz, liq = p.liquidationPx === null ? null : Number(p.liquidationPx);
    return liq === null ? null : ((Number(p.szi) > 0 ? mark - liq : liq - mark) / mark) * 100;
  };
  const px = (x) => (x === null ? "none" : Number(x).toPrecision(7));
  console.log("| Market | Side | Margin | Liq. price (app) | liquidationPx in the answer the app used | Distance (app) | Distance from that answer | liquidationPx read again (seconds later) |");
  console.log("|---|---|---|---|---|---|---|---|");
  for (const s of shown) {
    const coin = s.id.slice(3);
    const p = byCoin[coin];
    if (!p) {
      note(`${coin}: in the app, not in the API answer`);
      continue;
    }
    const used = snapshot[coin];
    if (!used) note(`${coin}: no answer captured`);
    const du = used ? dist(used) : null;
    console.log(`| ${coin} | ${Number(p.szi) > 0 ? "long" : "short"} | ${p.leverage.type} | ${s.liq} | ${used ? px(used.liquidationPx) : "—"} | ${s.dist} | ${du === null ? "—" : du.toFixed(1) + "%"} | ${px(p.liquidationPx)} |`);
  }
  await ctx.close();
}

// ---- phone view ---------------------------------------------------------------------------------------------------
{
  const ctx = await context({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: IPHONE_UA, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  watch(page);
  await page.goto(`${BASE}/w/${WALLET}`, { waitUntil: "domcontentloaded" });
  await page
    .waitForFunction(() => {
      const v = document.querySelector('[data-testid="phone-view"]');
      return v && v.getAttribute("data-state") !== "loading";
    }, null, { timeout: 45_000 })
    .catch(() => note("phone view did not leave its loading state"));
  await page.waitForTimeout(1500);
  if (!(await page.$('[data-testid="phone-venue-link"]'))) note("phone view: no Open on Hyperliquid link on the top position");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (overflow > 0) note(`phone overflows by ${overflow}px`);
  await page.screenshot({ path: `${OUT}/phone-390-dark.png`, fullPage: false });
  await page.screenshot({ path: `${OUT}/phone-390-dark-full.png`, fullPage: true });
  await ctx.close();
}

if (rpcCalls.length) note(`${rpcCalls.length} /api/rpc request(s) for an EVM wallet`);
await browser.close();
console.log(problems.length ? `\n${problems.length} problem(s)` : "\nno problems");
process.exit(problems.length ? 1 : 0);

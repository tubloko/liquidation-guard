// Visual-regression-light: drives the running app in the locally installed Chrome (playwright-core, no browser
// download), saves screenshots of the key screens at desktop 1440 and mobile 375, and fails when a screen is missing
// its key element, overflows horizontally, or logs a page error. Read-only: it stops at the simulation result and
// never signs anything (no wallet is connected).
//
//   npm run build && npm run start -- --port 3200
//   npm run screenshots -- --label after [--base http://localhost:3200] [--wallet <address>] [--multi <a,b,...>] [--theme light]
//
// No wallet address is kept in this file: by default the wallets are the home page's example links; --multi adds
// more wallets (comma-separated) to the combined cockpit.
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > -1 ? process.argv[i + 1] : d;
};
const BASE = arg("base", "http://localhost:3200");
const LABEL = arg("label", "after");
const THEME = arg("theme", "");
const OUT = fileURLToPath(new URL("../docs/screenshots/", import.meta.url));
// --wallet, else the home page's example wallets (read from its /w/<address> links). The first one with an
// add-collateral button is used.
let WALLETS = arg("wallet") ? [arg("wallet")] : [];
// Combined cockpit: those wallets plus --multi.
const EXTRA = (arg("multi", "") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const VIEWPORTS = [
  { name: "desktop-1440", width: 1440, height: 900, deviceScaleFactor: 1, isMobile: false },
  { name: "mobile-375", width: 375, height: 812, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
];

mkdirSync(OUT, { recursive: true });
const problems = [];
const note = (m) => (problems.push(m), console.error(`  ✗ ${m}`));
const browser = await chromium.launch({ channel: "chrome", headless: true });

for (const vp of VIEWPORTS) {
  const { name, ...opts } = vp;
  const ctx = await browser.newContext({ ...opts, viewport: { width: vp.width, height: vp.height }, reducedMotion: "reduce", colorScheme: "dark" });
  if (THEME) await ctx.addInitScript((t) => { try { localStorage.setItem("lg:theme", t); } catch {} }, THEME);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => note(`${name}: page error: ${e.message}`));
  const file = (shot) => `${OUT}${LABEL}${THEME ? `-${THEME}` : ""}-${shot}-${name}.png`;
  const overflow = async (shot) => {
    const o = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (o > 1) note(`${name}/${shot}: horizontal overflow of ${o}px`);
  };
  const snap = async (shot, o = {}) => {
    await overflow(shot);
    await page.screenshot({ path: file(shot), ...o });
    console.log(`  ✓ ${LABEL} ${shot} ${name}`);
  };

  // 1. Home
  await page.goto(BASE, { waitUntil: "networkidle" });
  if (!(await page.getByPlaceholder(/wallet address/i).count())) note(`${name}/home: no address input`);
  if (!WALLETS.length) {
    WALLETS = [...new Set(await page.$$eval('a[href^="/w/"]', (as) => as.map((a) => a.getAttribute("href").slice(3))))];
    if (!WALLETS.length) note(`${name}/home: no example wallet links; pass --wallet`);
  }
  const MULTI = [...new Set([...WALLETS, ...EXTRA])];
  await snap("home", { fullPage: true });

  // 2. Wallet cockpit
  let found = false;
  for (const w of WALLETS) {
    await page.goto(`${BASE}/w/${w}`, { waitUntil: "domcontentloaded" });
    try {
      await page.locator('[aria-label="Positions"]').waitFor({ timeout: 30_000 });
      await page.locator("#whatif-h").waitFor({ timeout: 15_000 });
      found = true;
      if (await page.getByRole("button", { name: /add collateral|preview add/i }).and(page.locator(":enabled")).count()) break;
    } catch {}
  }
  if (!found) {
    note(`${name}/wallet: no example wallet has open positions right now`);
    await snap("wallet-empty", { fullPage: true });
  } else {
    await page.waitForTimeout(1500);
    await snap("wallet", { fullPage: true });

    // 3. Slider moment: jump to the first liquidation
    const whatif = page.locator('section[aria-labelledby="whatif-h"]');
    const jump = whatif.getByRole("button", { name: /first liquidation|liquidation \(/i }).first();
    if (await jump.count()) {
      await jump.click();
      await page.waitForTimeout(600);
      if (!(await whatif.getByText(/liquidated/i).count())) note(`${name}/slider: no liquidated state after the jump`);
    } else note(`${name}/slider: no jump button`);
    await whatif.scrollIntoViewIfNeeded();
    await overflow("slider");
    await whatif.screenshot({ path: file("slider") });
    console.log(`  ✓ ${LABEL} slider ${name}`);

    // 4. Add-collateral sheet: preview + simulation only (no wallet connected, so no sign button can exist)
    const add = page.getByRole("button", { name: /add collateral|preview add/i }).and(page.locator(":enabled")).and(page.locator(":visible")).first();
    if (await add.count()) {
      await add.click();
      const dialog = page.getByRole("dialog");
      await dialog.waitFor({ timeout: 5000 });
      await dialog.locator("#ac-amount").fill("0.01");
      await page.waitForTimeout(400);
      await snap("sheet-preview");
      await dialog.getByRole("button", { name: /simulate/i }).click();
      try {
        await dialog.getByText(/what you sign/i).or(dialog.getByRole("alert")).first().waitFor({ timeout: 45_000 });
      } catch {
        note(`${name}/sheet: no simulation result within 45 s`);
      }
      await page.waitForTimeout(500);
      if (await dialog.getByRole("button", { name: /^sign/i }).count()) note(`${name}/sheet: a sign button is offered without a connected wallet`);
      await snap("sheet-review");
    } else note(`${name}/sheet: no enabled add-collateral button on this wallet`);
  }

  // 5. Liquidation map
  await page.goto(`${BASE}/map/SOL`, { waitUntil: "domcontentloaded" });
  try {
    await page.locator('svg[role="img"]').first().waitFor({ timeout: 20_000 });
  } catch {
    note(`${name}/map: chart did not render`);
  }
  await page.waitForTimeout(1200);
  await snap("map", { fullPage: true });

  // 6. Combined cockpit: the example + fixture wallets in the watchlist (localStorage of this throwaway context).
  await page.evaluate((list) => {
    const colors = ["#8fb0ff", "#f0b23e", "#c58cff", "#4cc9f0", "#ff8fb1", "#a3d977", "#ff9f5a", "#9aa5b8"];
    localStorage.setItem("lg:watchlist:v1", JSON.stringify(list.map((address, i) => ({ address, color: colors[i % 8], addedAt: i }))));
  }, MULTI);
  await page.goto(`${BASE}/wallets`, { waitUntil: "domcontentloaded" });
  try {
    await page.waitForFunction(
      (n) => document.querySelectorAll('section[aria-label="Watchlist"] [data-load="ready"]:not([data-pending]), section[aria-label="Watchlist"] [data-load="stale"]').length >= n,
      MULTI.length,
      { timeout: 60_000 },
    );
  } catch {
    note(`${name}/multiwallet: not every wallet loaded within 45 s`);
  }
  await page.waitForTimeout(800);
  // Top of the page (header, watchlist, totals, slider, first wallet blocks): the full page is many screens long.
  const h = await page.evaluate(() => document.documentElement.scrollHeight);
  await snap("multiwallet", { fullPage: true, clip: { x: 0, y: 0, width: vp.width, height: Math.min(h, vp.isMobile ? 3200 : 2600) } });
  await ctx.close();
}
await browser.close();
if (problems.length) {
  console.error(`\n${problems.length} problem(s).`);
  process.exit(1);
}
console.log("\nAll screens rendered.");

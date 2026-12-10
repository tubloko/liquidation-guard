// Theme comparison screenshots in the locally installed Chrome (playwright-core, no browser download): each screen is
// loaded once per viewport and re-themed in place (<html data-theme>), so every theme shows the same data.
// Screens: wallet cockpit (the home page's example wallets; phones get the phone view), one action sheet in its
// preview state (no wallet is connected, so nothing can be signed or sent), /map/SOL, and the synthetic board / phone
// stories, which show every risk level at once (they need DESIGN_PREVIEW=1).
//
//   npm run build && DESIGN_PREVIEW=1 npm run start -- --port 3220
//   node scripts/theme-screenshots.mjs --out <dir> [--base http://localhost:3220] [--themes dark,ember,oxblood,graphite] [--wallet <address>]
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > -1 ? process.argv[i + 1] : d;
};
const BASE = arg("base", "http://localhost:3220");
const OUT = arg("out");
const THEMES = arg("themes", "dark,ember,oxblood,graphite").split(",");
if (!OUT) {
  console.error("pass --out <dir>");
  process.exit(2);
}
mkdirSync(OUT, { recursive: true });
const IPHONE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900, deviceScaleFactor: 1, cap: 2200 },
  { name: "phone", width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: IPHONE_UA, cap: 2000 },
];
const problems = [];
const note = (m) => (problems.push(m), console.error(`  ✗ ${m}`));
const browser = await chromium.launch({ channel: "chrome", headless: true });
let wallets = arg("wallet") ? [arg("wallet")] : [];

for (const { name, cap, ...opts } of VIEWPORTS) {
  const ctx = await browser.newContext({ ...opts, viewport: { width: opts.width, height: opts.height }, reducedMotion: "reduce", colorScheme: "dark" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => note(`${name}: page error: ${e.message}`));
  /** One screenshot per theme of whatever is on screen now. full: the page from the top, at most `cap` px tall. */
  const shots = async (screen, full) => {
    for (const t of THEMES) {
      await page.evaluate((v) => {
        document.documentElement.dataset.theme = v;
        try {
          localStorage.setItem("lg:theme", v);
        } catch {}
      }, t);
      await page.waitForTimeout(350);
      const applied = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--bg").trim());
      const o = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (o > 1) note(`${name}/${screen}/${t}: horizontal overflow of ${o}px`);
      const path = `${OUT}/${screen}-${name}-${t}.png`;
      if (full) {
        const h = await page.evaluate(() => document.documentElement.scrollHeight);
        await page.screenshot({ path, fullPage: true, clip: { x: 0, y: 0, width: opts.width, height: Math.min(h, cap) } });
      } else await page.screenshot({ path });
      console.log(`  ✓ ${screen} ${name} ${t} (--bg ${applied})`);
    }
  };

  if (!wallets.length) {
    await page.goto(BASE, { waitUntil: "networkidle" });
    wallets = [...new Set(await page.$$eval('a[href^="/w/"]', (as) => as.map((a) => a.getAttribute("href").slice(3))))];
    if (!wallets.length) note("no example wallet links on the home page; pass --wallet");
  }

  // 1. Wallet cockpit (+ 2. action sheet, preview state only)
  // Phones: "Preview" opens the sheet; the primary button is a link into a wallet app and is never clicked here.
  const ready = name === "phone" ? '[data-testid="phone-view"]:not([data-state="loading"])' : '[aria-label="Positions"]';
  const action = () => page.getByRole("button", { name: name === "phone" ? /^preview$/i : /add collateral|preview add|add margin|repay|preview/i }).and(page.locator(":enabled")).and(page.locator(":visible")).first();
  let found = false;
  for (const w of wallets) {
    await page.goto(`${BASE}/w/${w}`, { waitUntil: "domcontentloaded" });
    try {
      await page.locator(ready).first().waitFor({ timeout: 45_000 });
      found = true;
      if (await action().count()) break;
    } catch {}
  }
  if (!found) note(`${name}/cockpit: no example wallet loaded`);
  await page.waitForTimeout(2500);
  await shots("cockpit", true);
  if (found && (await action().count())) {
    await action().click();
    const dialog = page.getByRole("dialog");
    try {
      await dialog.waitFor({ timeout: 8000 });
      const amount = dialog.locator("#ac-amount");
      if (await amount.count()) await amount.fill("0.01");
      await page.waitForTimeout(1200);
      if (await dialog.getByRole("button", { name: /^sign/i }).and(page.locator(":enabled")).count()) note(`${name}/sheet: an enabled sign button without a connected wallet`);
      await shots("sheet", false);
    } catch {
      note(`${name}/sheet: no dialog opened`);
    }
  } else note(`${name}/sheet: no action button on the example wallets`);

  // 3. Map
  await page.goto(`${BASE}/map/SOL`, { waitUntil: "domcontentloaded" });
  try {
    await page.locator('svg[role="img"]').first().waitFor({ timeout: 30_000 });
  } catch {
    note(`${name}/map: chart did not render`);
  }
  await page.waitForTimeout(1500);
  await shots("map", true);

  // 4. Every level at once: the synthetic stories (404 without DESIGN_PREVIEW=1)
  const story = await page.goto(`${BASE}/design/${name === "phone" ? "phone" : "board"}`, { waitUntil: "domcontentloaded" });
  if (story?.ok()) {
    await page.waitForTimeout(2500);
    await shots("levels", true);
  } else note(`${name}/levels: the design story is off (start the server with DESIGN_PREVIEW=1)`);
  await ctx.close();
}
await browser.close();
if (problems.length) {
  console.error(`\n${problems.length} problem(s)`);
  process.exit(1);
}

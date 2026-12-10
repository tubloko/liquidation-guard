// Liquidation history card and latest-liquidations strip screenshots (docs/liq-history.md), in the locally installed
// Chrome (playwright-core, no browser download).
//
//   NEXT_PUBLIC_DATA_BASE_URL=<data host with liquidations/recent.json> npm run build && npm run start -- --port 3311
//   node scripts/liq-history-screenshots.mjs --wallets <local json> [--base http://localhost:3311] [--out <dir>] [--local-data]
//
// --wallets: a local file (never committed) { "cards": [{ "name": "jupiter", "address": "…" }, …] }. Only the card
// element is captured, never the page head, so no address is in the images. --local-data: the data host is a local
// http:// server; the page's CSP lists https data origins only, so the browser context bypasses CSP.
import { chromium } from "playwright-core";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > -1 ? process.argv[i + 1] : d;
};
const BASE = arg("base", "http://localhost:3311");
const OUT = arg("out", "liq-history-shots");
const W = JSON.parse(readFileSync(arg("wallets"), "utf8"));
const LOCAL_DATA = process.argv.includes("--local-data");
mkdirSync(OUT, { recursive: true });
const checks = {};
const browser = await chromium.launch({ channel: "chrome" });

async function ctxPage({ width = 1440, height = 1000, theme = "dark" }) {
  const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: theme, deviceScaleFactor: 2, bypassCSP: LOCAL_DATA });
  return { ctx, page: await ctx.newPage() };
}
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

// 1. the strip on /map/SOL (desktop dark + light, phone), "All" too
for (const [name, o, all] of [
  ["map-strip-desktop-dark", {}, false],
  ["map-strip-desktop-dark-all", {}, true],
  ["map-strip-desktop-light", { theme: "light" }, false],
  ["map-strip-phone-390-dark", { width: 390, height: 844 }, false],
]) {
  const { ctx, page } = await ctxPage(o);
  await page.goto(`${BASE}/map/SOL`, { waitUntil: "networkidle" });
  const strip = page.getByTestId("liqfeed");
  await strip.waitFor({ timeout: 30000 });
  if (all) await strip.getByRole("button", { name: "All" }).click();
  await page.waitForTimeout(600);
  await strip.screenshot({ path: `${OUT}/${name}.png` });
  if (name === "map-strip-desktop-dark") await page.screenshot({ path: `${OUT}/map-page-desktop-dark.png` });
  checks[name] = { overflowPx: await overflow(page), items: await page.getByTestId("liqfeed-item").count(), day: await page.getByTestId("liqfeed-day").innerText() };
  await ctx.close();
}

// 2. the card per wallet, opened by the shared link
for (const w of W.cards ?? []) {
  for (const [suffix, o] of [["desktop-dark", {}], ["phone-390-dark", { width: 390, height: 844 }]]) {
    const { ctx, page } = await ctxPage(o);
    await page.goto(`${BASE}/w/${w.address}?card=liquidations`, { waitUntil: "domcontentloaded" });
    const card = page.locator('[data-card="liqhist"]');
    await card.waitFor({ timeout: 60000 });
    await page.waitForFunction(() => {
      const c = document.querySelector('[data-card="liqhist"]');
      return c && ["live", "error", "empty"].includes(c.getAttribute("data-state"));
    }, null, { timeout: 120000 });
    await card.scrollIntoViewIfNeeded();
    await page.waitForTimeout(800);
    await card.screenshot({ path: `${OUT}/card-${w.name}-${suffix}.png` });
    checks[`card-${w.name}-${suffix}`] = { state: await card.getAttribute("data-state"), overflowPx: await overflow(page), rows: await card.locator("tbody tr").count() };
    await ctx.close();
  }
}
writeFileSync(`${OUT}/checks.json`, JSON.stringify(checks, null, 2));
console.log(JSON.stringify(checks, null, 2));
await browser.close();

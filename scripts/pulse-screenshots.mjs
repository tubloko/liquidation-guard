// Market pulse screenshots (docs/market-pulse.md): the header chip, its panel and the phone chips, in the locally
// installed Chrome (playwright-core, no browser download). GET /api/pulse is answered from fixture files (made with
// scripts/pulse-dry-run.ts --fixture), their times moved to "now" so ages read as in production.
//
//   npm run build && npm run start -- --port 3412
//   node scripts/pulse-screenshots.mjs --fixtures <dir> [--base http://localhost:3412] [--out <dir>]
// Fixtures used: calm-feed.json, active-price-only.json, hot-price-only.json, hot-oi-proxy.json.
import { chromium } from "playwright-core";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > -1 ? process.argv[i + 1] : d;
};
const BASE = arg("base", "http://localhost:3412");
const OUT = arg("out", "pulse-shots");
const FX = arg("fixtures");
mkdirSync(OUT, { recursive: true });
const fixture = (name) => {
  const p = JSON.parse(readFileSync(`${FX}/${name}.json`, "utf8"));
  const shift = Date.now() - 2 * 60_000 - Date.parse(p.asOf);
  p.asOf = new Date(Date.parse(p.asOf) + shift).toISOString();
  if (p.liq.dataAt) p.liq.dataAt = new Date(Date.parse(p.liq.dataAt) + shift).toISOString();
  return p;
};
const checks = {};
const browser = await chromium.launch({ channel: "chrome" });

async function open(path, { fx, width = 1440, height = 900, theme = "dark" }) {
  const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: theme, deviceScaleFactor: 2 });
  await ctx.addInitScript((t) => {
    try {
      localStorage.setItem("lg:theme", t);
    } catch {}
  }, theme);
  const page = await ctx.newPage();
  await page.route("**/api/pulse", (r) => r.fulfill({ json: fixture(fx), headers: { "cache-control": "no-store" } }));
  await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" });
  await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
  return { ctx, page };
}
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
const navOverflow = (page) => page.evaluate(() => {
  const n = document.querySelector("header nav");
  return n ? n.scrollWidth - n.clientWidth : null;
});

// 1. header chip: calm / active / hot, desktop dark; hot light; header width check at 768 and 1024
for (const [name, fx, o] of [
  ["header-calm-desktop-dark", "calm-feed", {}],
  ["header-active-desktop-dark", "active-price-only", {}],
  ["header-hot-desktop-dark", "hot-oi-proxy", {}],
  ["header-hot-desktop-light", "hot-oi-proxy", { theme: "light" }],
  ["header-hot-768-dark", "hot-oi-proxy", { width: 768 }],
  ["header-hot-1024-dark", "hot-oi-proxy", { width: 1024 }],
]) {
  const { ctx, page } = await open("/map/SOL", { fx, ...o });
  const chip = page.getByTestId("pulse-header");
  await chip.waitFor({ timeout: 30000 });
  await page.waitForTimeout(400);
  await page.locator("header").screenshot({ path: `${OUT}/${name}.png` });
  checks[name] = { level: await chip.locator("button").getAttribute("data-pulse"), overflowPx: await overflow(page), navOverflowPx: await navOverflow(page), phoneChip: await page.getByTestId("pulse-page").count() };
  await ctx.close();
}

// 2. the panel: hot after the release (liquidations; open-interest proxy numbers), hot before it (price only), calm (feed only)
for (const [name, fx, o] of [
  ["panel-hot-desktop-dark", "hot-oi-proxy", {}],
  ["panel-hot-desktop-light", "hot-oi-proxy", { theme: "light" }],
  ["panel-hot-price-only-desktop-dark", "hot-price-only", {}],
  ["panel-calm-feed-desktop-dark", "calm-feed", {}],
]) {
  const { ctx, page } = await open("/", { fx, ...o });
  const chip = page.getByTestId("pulse-header");
  await chip.waitFor({ timeout: 30000 });
  await chip.locator("button").click();
  const panel = page.getByTestId("pulse-panel");
  await panel.waitFor({ timeout: 15000 });
  await page.waitForTimeout(400);
  const box = await panel.boundingBox();
  await page.screenshot({ path: `${OUT}/${name}.png`, clip: { x: Math.max(0, box.x - 260), y: 0, width: Math.min(1440, box.width + 300), height: box.y + box.height + 16 } });
  checks[name] = { reason: await page.getByTestId("pulse-reason").innerText(), overflowPx: await overflow(page), panelRight: Math.round(box.x + box.width), viewport: page.viewportSize().width };
  // Escape closes and returns focus to the chip
  await page.keyboard.press("Escape");
  checks[name].closedByEscape = (await page.getByTestId("pulse-panel").count()) === 0;
  checks[name].focusBack = await page.evaluate(() => document.activeElement?.getAttribute("data-pulse") ?? null);
  await ctx.close();
}

// 3. phones: the chip on /map and the landing page (none in the header), the panel open on /map
for (const [name, path, fx, click] of [
  ["phone-map-390-dark", "/map/SOL", "hot-oi-proxy", false],
  ["phone-map-panel-390-dark", "/map/SOL", "hot-oi-proxy", true],
  ["phone-landing-390-dark", "/", "calm-feed", false],
  ["phone-landing-390-light", "/", "active-price-only", false],
]) {
  const { ctx, page } = await open(path, { fx, width: 390, height: 844, theme: name.endsWith("light") ? "light" : "dark" });
  const chip = page.getByTestId("pulse-page");
  await chip.waitFor({ timeout: 30000 });
  if (click) {
    await chip.locator("button").click();
    await page.getByTestId("pulse-panel").waitFor();
  }
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${OUT}/${name}.png` });
  checks[name] = { headerChip: await page.getByTestId("pulse-header").count(), overflowPx: await overflow(page) };
  if (click) {
    const b = await page.getByTestId("pulse-panel").boundingBox();
    checks[name].panel = { left: Math.round(b.x), right: Math.round(b.x + b.width) };
  }
  await ctx.close();
}

// 4. no data: /api/pulse answers level null → no chip anywhere
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.route("**/api/pulse", (r) => r.fulfill({ json: { ...fixture("calm-feed"), level: null, reason: "" } }));
  await page.goto(`${BASE}/map/SOL`, { waitUntil: "networkidle" });
  await page.waitForTimeout(800);
  checks["no-data"] = { headerChip: await page.getByTestId("pulse-header").count() };
  await ctx.close();
}
writeFileSync(`${OUT}/checks.json`, JSON.stringify(checks, null, 2));
console.log(JSON.stringify(checks, null, 2));
await browser.close();

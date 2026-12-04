// Screenshots for the liquidation radar features (lending levels on /map/SOL, the dynamic link card, the waitlist),
// in the locally installed Chrome (playwright-core, no browser download). Fails on a page error, a missing element or
// horizontal overflow. Read-only: nothing is submitted.
//
//   npm run dev -- --port 3200        (or build + start)
//   node scripts/radar-screenshots.mjs [--base http://localhost:3200]
import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > -1 ? process.argv[i + 1] : d;
};
const BASE = arg("base", "http://localhost:3200");
const OUT = fileURLToPath(new URL("../docs/screenshots/", import.meta.url));
mkdirSync(OUT, { recursive: true });
const problems = [];
const note = (m) => (problems.push(m), console.error(`  ✗ ${m}`));

const browser = await chromium.launch({ channel: "chrome", headless: true });
const VIEWPORTS = [
  { name: "desktop-1440", width: 1440, height: 900, deviceScaleFactor: 1, isMobile: false },
  { name: "mobile-375", width: 375, height: 812, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
];
for (const vp of VIEWPORTS) {
  const { name, ...opts } = vp;
  const ctx = await browser.newContext({ ...opts, viewport: { width: vp.width, height: vp.height }, reducedMotion: "reduce", colorScheme: "dark" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => note(`${name}: page error: ${e.message}`));
  for (const series of ["both", "lending"]) {
    await page.goto(`${BASE}/map/SOL?series=${series}`, { waitUntil: "networkidle" });
    await page.locator('svg[aria-label*="liquidation map"]').first().waitFor({ timeout: 30_000 });
    if (!(await page.getByText(/Lending debt liquidated by a 5% move/).count())) note(`${name}/${series}: no lending stat tile`);
    if (!(await page.getByRole("button", { name: "Both" }).count())) note(`${name}/${series}: no series toggle`);
    if (!(await page.getByText(/Pro alerts/).count())) note(`${name}/${series}: no waitlist block`);
    if (!(await page.getByText(/Powered by Jupiter/).count())) note(`${name}/${series}: no Jupiter attribution`);
    const o = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (o > 1) note(`${name}/${series}: horizontal overflow of ${o}px`);
    await page.waitForTimeout(600);
    const file = `${OUT}radar-map-sol-${series}-${name}.png`;
    await page.screenshot({ path: file, fullPage: true });
    console.log(`  ✓ ${file}`);
  }
  await ctx.close();
}

// The link card exactly as x.com fetches it.
const r = await fetch(`${BASE}/map/SOL/opengraph-image`);
const cc = r.headers.get("cache-control");
if (r.status !== 200 || r.headers.get("content-type") !== "image/png") note(`og: HTTP ${r.status} ${r.headers.get("content-type")}`);
writeFileSync(`${OUT}radar-og-sol.png`, Buffer.from(await r.arrayBuffer()));
console.log(`  ✓ ${OUT}radar-og-sol.png (cache-control: ${cc})`);
const html = await (await fetch(`${BASE}/map/SOL`)).text();
const og = /<meta property="og:image" content="([^"]+)"/.exec(html)?.[1];
if (!og || !og.includes("/map/SOL/opengraph-image")) note(`og:image meta missing or wrong: ${og}`);
else console.log(`  ✓ og:image ${og}`);

await browser.close();
if (problems.length) {
  console.error(`${problems.length} problem(s)`);
  process.exit(1);
}

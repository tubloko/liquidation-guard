// Phone view screenshots and checks (lib/layout/phone.ts) in the locally installed Chrome (playwright-core, no browser
// download). 375×812 and 390×844, dark and light, an iPhone user agent with touch (a phone browser without a wallet).
// For each: a wallet with positions, the same wallet opened from an alert link (?pos=&act=add), a wallet with no
// positions, the synthetic story (several positions; tap a row → it becomes the top one), and the same wallet in the
// "Full view" (the board as phones had it before) for the page-height comparison. Also checks that a desktop window
// keeps the board, that nothing overflows horizontally and that every control in the phone view is ≥ 44 px tall.
//
//   npm run build && DESIGN_PREVIEW=1 npm run start -- --port 3311
//   node scripts/phone-screenshots.mjs --wallet <address> --pos <position id, e.g. jup:…> --empty <address> \
//     [--base http://localhost:3311] [--out <dir>]
//
// No wallet address is kept in this file. A synthetic wallet with no positions (test/synthetic.ts):
//   npx tsx -e 'import {syntheticKey} from "./test/synthetic"; console.log(syntheticKey("jupiter/wallet-04"))'
import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > -1 ? process.argv[i + 1] : d;
};
const BASE = arg("base", "http://localhost:3311");
const WALLET = arg("wallet");
const POS = arg("pos");
const EMPTY = arg("empty");
if (!WALLET || !POS || !EMPTY) {
  console.error("pass --wallet <address> --pos <position id> --empty <address> (see the header of this file)");
  process.exit(2);
}
const OUT = arg("out", fileURLToPath(new URL("../docs/screenshots/phone/", import.meta.url)));
mkdirSync(OUT, { recursive: true });
const IPHONE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const VIEWPORTS = [
  { name: "375", width: 375, height: 812 },
  { name: "390", width: 390, height: 844 },
];

const problems = [];
const note = (m) => (problems.push(m), console.error(`  ✗ ${m}`));
const heights = [];
const browser = await chromium.launch({ channel: "chrome", headless: true });

async function settled(page, tag) {
  try {
    await page.waitForFunction(() => {
      const v = document.querySelector('[data-testid="phone-view"]');
      return v && v.getAttribute("data-state") !== "loading";
    }, null, { timeout: 45_000 });
  } catch {
    note(`${tag}: the phone view did not leave its loading state`);
  }
  await page.waitForTimeout(1200);
}

async function measure(page, tag) {
  const m = await page.evaluate(() => {
    const small = [];
    for (const el of document.querySelectorAll('[data-testid="phone-view"] :is(button, a)')) {
      const r = el.getBoundingClientRect();
      if (r.height && r.height < 44) small.push(`${el.textContent?.trim().slice(0, 30)} ${Math.round(r.height)}px`);
    }
    return { h: document.documentElement.scrollHeight, overflow: document.documentElement.scrollWidth - window.innerWidth, small };
  });
  if (m.overflow > 1) note(`${tag}: horizontal overflow of ${m.overflow}px`);
  if (m.small.length) note(`${tag}: touch targets under 44 px: ${m.small.join(", ")}`);
  return m.h;
}

const shot = (page, name) => page.screenshot({ path: `${OUT}${name}.png`, fullPage: true });

for (const vp of VIEWPORTS)
  for (const theme of ["dark", "light"]) {
    const tag = `${vp.name}-${theme}`;
    const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, isMobile: true, hasTouch: true, userAgent: IPHONE_UA, deviceScaleFactor: 2, colorScheme: theme });
    await ctx.addInitScript((t) => {
      try {
        localStorage.setItem("lg:theme", t);
      } catch {}
    }, theme);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => note(`${tag}: page error: ${e.message}`));

    // 1. a wallet with positions
    await page.goto(`${BASE}/w/${WALLET}`);
    await settled(page, `${tag}/example`);
    const phoneH = await measure(page, `${tag}/example`);
    await shot(page, `phone-${tag}-example`);

    // 2. the alert link: that position on top, "From your alert"
    await page.goto(`${BASE}/w/${WALLET}?pos=${encodeURIComponent(POS)}&act=add`);
    await settled(page, `${tag}/alert`);
    const top = await page.getAttribute('[data-testid="phone-top"]', "data-position").catch(() => null);
    if (!top?.endsWith(`|${POS}`)) note(`${tag}/alert: top position is ${top}, expected …|${POS}`);
    if (!(await page.locator('[data-testid="phone-alert"]').count())) note(`${tag}/alert: no "From your alert" line`);
    const alertH = await measure(page, `${tag}/alert`);
    await shot(page, `phone-${tag}-alert`);
    if (tag === "375-dark") {
      // the primary action without a wallet: open in the wallet's browser; then the preview sheet
      await page.click('[data-testid="phone-action"]');
      await page.waitForTimeout(300);
      await shot(page, `phone-${tag}-alert-open-in-wallet`);
      await page.getByRole("button", { name: "Preview" }).click();
      try {
        await page.locator('[role="dialog"]').waitFor({ timeout: 15_000 });
        await page.waitForTimeout(1500);
        await page.screenshot({ path: `${OUT}phone-${tag}-alert-preview-sheet.png` });
      } catch {
        note(`${tag}/alert: the preview sheet did not open`);
      }
    }

    // 3. a wallet with no positions
    await page.goto(`${BASE}/w/${EMPTY}`);
    await settled(page, `${tag}/empty`);
    const state = await page.getAttribute('[data-testid="phone-view"]', "data-state");
    if (state !== "empty") note(`${tag}/empty: state ${state}`);
    const emptyH = await measure(page, `${tag}/empty`);
    await shot(page, `phone-${tag}-empty`);

    // 4. the synthetic story: several positions; a tapped row becomes the top one
    const story = await page.goto(`${BASE}/design/phone`);
    if (story?.ok()) {
      await page.locator('[data-testid="phone-top"]').waitFor({ timeout: 15_000 });
      await measure(page, `${tag}/story`);
      await shot(page, `phone-${tag}-story`);
      const first = page.locator('[data-testid="phone-view"] ul button').first();
      const id = await first.getAttribute("data-position");
      await first.click();
      await page.waitForTimeout(800);
      const now = await page.getAttribute('[data-testid="phone-top"]', "data-position");
      if (now !== id) note(`${tag}/story: tapped ${id}, top is ${now}`);
      if (tag === "375-dark") await shot(page, `phone-${tag}-story-tapped`);
    } else note(`${tag}/story: /design/phone answered ${story?.status()} (run the server with DESIGN_PREVIEW=1)`);

    // 5. Full view: the board as phones had it before (the choice is remembered per device)
    await page.goto(`${BASE}/w/${WALLET}`);
    await settled(page, `${tag}/before-full`);
    await page.click('[data-testid="full-view"]');
    try {
      await page.locator('[data-testid="board"]').waitFor({ timeout: 20_000 });
      await page.waitForFunction(() => !document.querySelector('[data-card="closest"][data-state="loading"]'), null, { timeout: 45_000 });
    } catch {
      note(`${tag}/full: the board did not load`);
    }
    await page.waitForTimeout(2500);
    const stored = await page.evaluate(() => localStorage.getItem("lg:view:v1"));
    if (stored !== '"full"') note(`${tag}/full: choice stored as ${stored}`);
    await page.reload();
    await page.locator('[data-testid="board"]').waitFor({ timeout: 20_000 }).catch(() => note(`${tag}/full: the board is not kept after a reload`));
    await page.waitForFunction(() => !document.querySelector('[data-card="closest"][data-state="loading"]'), null, { timeout: 45_000 }).catch(() => {});
    await page.waitForTimeout(2500);
    const fullH = await page.evaluate(() => document.documentElement.scrollHeight);
    if (tag === "375-dark") await page.screenshot({ path: `${OUT}full-${tag}-example.png`, fullPage: true });
    await page.goto(`${BASE}/w/${EMPTY}`);
    await page.locator('[data-testid="board"]').waitFor({ timeout: 20_000 }).catch(() => {});
    await page.waitForTimeout(4000);
    const fullEmptyH = await page.evaluate(() => document.documentElement.scrollHeight);
    // back to the phone view from the board
    await page.click('[data-testid="phone-view-toggle"]');
    await page.locator('[data-testid="phone-view"][data-state]').waitFor({ timeout: 10_000 }).catch(() => note(`${tag}/full: "Phone view" did not switch back`));
    await page.evaluate(() => localStorage.removeItem("lg:view:v1"));

    heights.push({ viewport: tag, phone: phoneH, alert: alertH, empty: emptyH, fullBoard: fullH, fullBoardEmpty: fullEmptyH });
    console.log(`  ✓ ${tag}: phone ${phoneH}px · alert ${alertH}px · empty ${emptyH}px · full board ${fullH}px · full board empty ${fullEmptyH}px`);
    await ctx.close();
  }

// Desktop keeps the board; reduced motion is followed.
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/w/${WALLET}`);
  await page.locator('[data-testid="board"]').waitFor({ timeout: 20_000 }).catch(() => note("1440: no board"));
  if (await page.locator('[data-testid="phone-view"]').count()) note("1440: the phone view is shown on a desktop");
  const motion = await page.evaluate(() => document.documentElement.dataset.motion);
  if (motion !== "reduce") note(`1440: data-motion is ${motion}`);
  console.log("  ✓ 1440: board, no phone view");
  await ctx.close();
}

await browser.close();
writeFileSync(`${OUT}heights.json`, JSON.stringify(heights, null, 2) + "\n");
if (problems.length) {
  console.error(`\n${problems.length} problem(s)`);
  process.exit(1);
}
console.log(`\nok: screenshots in ${OUT}`);

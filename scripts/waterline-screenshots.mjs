// Waterline step 2 screenshots: the board pages in the locally installed Chrome (playwright-core, no browser
// download). Kept in git (21 files): 1440 dark, 1440 light and 375 dark, motion on. `--all` also renders 375 light
// and every reduced-motion variant (8 combinations; do not commit those: they look the same when still).
// Fails when a page logs a page error, overflows horizontally, misses its key element, the reduced-motion attribute
// does not follow the setting, or a wallet's bell does not open that wallet's alert settings.
//
//   npm run build && DESIGN_PREVIEW=1 npm run start -- --port 3201
//   node scripts/waterline-screenshots.mjs --wallet <address> [--base http://localhost:3201] [--label waterline-step2]
//
// No wallet address is kept in this file. For a synthetic wallet (test/synthetic.ts; it has no positions, so the
// cards show their empty states):
//   npx tsx -e 'import {syntheticKey} from "./test/synthetic"; console.log(syntheticKey("jupiter/wallet-04"))'
// The presets with real-looking rows come from the dev-only story /design/board (synthetic positions), which needs
// DESIGN_PREVIEW=1 on the server.
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > -1 ? process.argv[i + 1] : d;
};
const BASE = arg("base", "http://localhost:3201");
const LABEL = arg("label", "waterline-step2");
const WALLET = arg("wallet");
if (!WALLET) {
  console.error("pass --wallet <address> (see the header of this file for a synthetic one)");
  process.exit(2);
}
const OUT = fileURLToPath(new URL("../docs/screenshots/", import.meta.url));
const VIEWPORTS = [
  { name: "1440", width: 1440, height: 900, isMobile: false },
  { name: "375", width: 375, height: 812, isMobile: true, hasTouch: true },
];
const MAX_H = { 1440: 2400, 375: 3000 }; // the top of long pages: the full board is many screens on a phone

mkdirSync(OUT, { recursive: true });
const problems = [];
const note = (m) => (problems.push(m), console.error(`  ✗ ${m}`));
const browser = await chromium.launch({ channel: "chrome", headless: true });

const ALL = process.argv.includes("--all");
const KEPT = new Set(["1440-dark-motion", "1440-light-motion", "375-dark-motion"]);
// Without --all one reduced-motion pass still runs (checks only, no files).
const CHECK_ONLY = new Set(ALL ? [] : ["1440-dark-reduced"]);

for (const vp of VIEWPORTS)
  for (const theme of ["dark", "light"])
    for (const motion of ["motion", "reduced"]) {
      const { name, ...opts } = vp;
      if (!ALL && !KEPT.has(`${name}-${theme}-${motion}`) && !CHECK_ONLY.has(`${name}-${theme}-${motion}`)) continue;
      const save = !CHECK_ONLY.has(`${name}-${theme}-${motion}`);
      const tag = `${name}-${theme}-${motion}`;
      const ctx = await browser.newContext({ ...opts, viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 1, colorScheme: theme, reducedMotion: motion === "reduced" ? "reduce" : "no-preference" });
      // The theme is this app's stored choice. Motion is NOT stored: the attribute must follow the system setting.
      await ctx.addInitScript(([t, w]) => {
        try {
          localStorage.setItem("lg:theme", t);
          if (!localStorage.getItem("lg:watchlist:v1")) localStorage.setItem("lg:watchlist:v1", JSON.stringify([{ address: w, color: "#8fb0ff", addedAt: 0 }]));
        } catch {}
      }, [theme, WALLET]);
      const page = await ctx.newPage();
      page.on("pageerror", (e) => note(`${tag}: page error: ${e.message}`));
      const preset = (p) => page.evaluate((x) => localStorage.setItem("lg:layout:v1", JSON.stringify({ preset: x, layouts: {} })), p);
      const snap = async (shot) => {
        const m = await page.evaluate(() => ({ overflow: document.documentElement.scrollWidth - window.innerWidth, motion: document.documentElement.dataset.motion, h: document.documentElement.scrollHeight }));
        if (m.overflow > 1) note(`${tag}/${shot}: horizontal overflow of ${m.overflow}px`);
        if (m.motion !== (motion === "reduced" ? "reduce" : "full")) note(`${tag}/${shot}: data-motion is ${m.motion}`);
        if (save) await page.screenshot({ path: `${OUT}${LABEL}-${shot}-${tag}.png`, fullPage: true, clip: { x: 0, y: 0, width: vp.width, height: Math.min(m.h, MAX_H[name]) } });
        console.log(`  ✓ ${shot} ${tag}`);
      };
      const board = async (shot, cards) => {
        try {
          await page.locator('[data-testid="board"]').waitFor({ timeout: 20_000 });
          await page.waitForFunction(() => !document.querySelector('[data-testid="board"] [data-card="closest"][data-state="loading"]'), null, { timeout: 45_000 });
        } catch {
          note(`${tag}/${shot}: the board did not leave its loading state`);
        }
        const got = await page.$$eval('[data-testid="board"] > [data-card]', (els) => els.map((e) => e.dataset.card));
        if (cards && got.join() !== cards.join()) note(`${tag}/${shot}: cards ${got.join()} (expected ${cards.join()})`);
        if (await page.locator('[data-testid="motion-toggle"]:visible').count() !== 1) note(`${tag}/${shot}: no single visible Reduce motion switch`);
        await page.waitForTimeout(1500);
        await snap(shot);
      };

      // 1. Landing
      await page.goto(BASE, { waitUntil: "networkidle" });
      if (!(await page.getByPlaceholder(/wallet address/i).count())) note(`${tag}/home: no address input`);
      // the story: counters filled from the snapshot; static (all four captions) under reduced motion
      await page.locator('[data-testid="story-usd"]').waitFor({ timeout: 20_000 }).catch(() => note(`${tag}/home: no story`));
      await page.waitForFunction(() => /\$/.test(document.querySelector('[data-testid="story-price"]')?.textContent ?? ""), null, { timeout: 20_000 }).catch(() => note(`${tag}/home: the story has no numbers`));
      const caps = await page.locator(".story .cap.on").count();
      if (caps !== (motion === "reduced" ? 4 : 1)) note(`${tag}/home: ${caps} story captions shown`);
      await page.waitForTimeout(800);
      await snap("home");
      // one frame of the scroll story (the counters row), kept for the desktop dark variant only
      if (save && tag === "1440-dark-motion") {
        await page.evaluate(() => {
          const el = document.querySelector(".story"), top = el.getBoundingClientRect().top + scrollY;
          window.scrollTo(0, top - 56 + (el.offsetHeight - (innerHeight - 56)) * 0.6);
        });
        await page.waitForTimeout(700);
        await page.screenshot({ path: `${OUT}${LABEL}-story-${tag}.png` });
        console.log(`  ✓ story ${tag}`);
        await page.evaluate(() => window.scrollTo(0, 0));
      }

      // 2. Wallet cockpit (synthetic wallet: empty states) and 3. combined cockpit, default preset
      await page.goto(`${BASE}/w/${WALLET}`, { waitUntil: "domcontentloaded" });
      await preset("perps");
      await page.reload({ waitUntil: "domcontentloaded" });
      // phones start with fewer cards; the rest are in the "More cards" list under the board
      await board("wallet", vp.isMobile ? ["closest", "summary", "whatif", "jup", "phx", "alerts", "wallets"] : ["closest", "summary", "whatif", "jup", "phx", "map", "move5", "move10", "alerts", "collateral", "trust", "wallets"]);
      if (vp.isMobile) {
        const more = await page.$$eval('[data-testid="more-cards"] [data-more]', (els) => els.map((e) => e.dataset.more));
        if (more.join() !== "map,move5,move10,collateral,trust") note(`${tag}/wallet: More cards lists ${more.join()}`);
      } else if (await page.locator('[data-testid="more-cards"]').count()) note(`${tag}/wallet: More cards shown on a wide screen`);
      if (await page.locator('[data-testid="mark-ticker"]').count() !== (vp.width >= 1280 ? 1 : 0)) note(`${tag}/wallet: the header ticker is ${vp.width >= 1280 ? "missing" : "mounted on a narrow screen"}`);
      await page.goto(`${BASE}/wallets`, { waitUntil: "domcontentloaded" });
      if (!(await page.locator('section[aria-label="Watchlist"]').count())) note(`${tag}/wallets: no wallet manager`);
      await board("wallets");

      // 4. Liquidation map
      await page.goto(`${BASE}/map/SOL`, { waitUntil: "domcontentloaded" });
      try {
        await page.locator('svg[role="img"]').first().waitFor({ timeout: 20_000 });
      } catch {
        note(`${tag}/map: chart did not render`);
      }
      await page.waitForTimeout(1200);
      await snap("map");

      // 5. The three presets with synthetic positions (dev-only story). The switch is clicked, so the re-deal runs.
      const story = await page.goto(`${BASE}/design/board?rows=20`, { waitUntil: "domcontentloaded" });
      if (story?.status() === 404) note(`${tag}/story: /design/board answers 404 (start the server with DESIGN_PREVIEW=1)`);
      else {
        await page.locator('[data-card="jup"] table.pos tbody tr').first().waitFor({ timeout: 30_000 }).catch(() => note(`${tag}/story: no synthetic rows`));
        await board("board-perps");
        for (const p of ["borrower", "all"]) {
          await page.locator(`[data-testid="preset-switch"] [data-preset="${p}"]`).click();
          await page.waitForTimeout(1200);
          if ((await page.evaluate(() => JSON.parse(localStorage.getItem("lg:layout:v1") ?? "{}").preset)) !== p) note(`${tag}/story: preset ${p} was not stored`);
          await board(`board-${p === "all" ? "everything" : p}`);
        }
        // a wallet's bell opens that wallet's own alert settings inside Wallet groups, without selecting the wallet
        const bell = page.locator('[data-card="wallets"] [data-wallet-row] button[aria-label^="Alerts for"]').first();
        await bell.click();
        if (!(await page.locator('[data-card="wallets"] [id^="alerts-"] section[aria-label="Alerts"]').count())) note(`${tag}/story: the wallet bell did not open its alert settings`);
        if (await page.locator('[data-card="wallets"] [aria-current="true"]').count()) note(`${tag}/story: opening a wallet's alerts selected the wallet`);
        await bell.click();
        // the layout survives a reload, and the default board is not dealt first
        await page.reload({ waitUntil: "domcontentloaded" });
        const firstBoard = await page.evaluate(() => new Promise((res) => {
          const look = () => {
            const b = document.querySelector('[data-testid="board"]');
            b ? res(b.querySelectorAll(":scope > [data-card]").length) : requestAnimationFrame(look);
          };
          look();
        }));
        const want = vp.isMobile ? 8 : 15;
        if (firstBoard !== want) note(`${tag}/story: the first board after a reload had ${firstBoard} cards (expected ${want})`);
        await page.locator('[data-testid="preset-switch"] [data-preset="all"][aria-pressed="true"]').waitFor({ timeout: 10_000 }).catch(() => note(`${tag}/story: the preset did not survive a reload`));
      }
      await ctx.close();
    }
await browser.close();
if (problems.length) {
  console.error(`\n${problems.length} problem(s).`);
  process.exit(1);
}
console.log("\nAll screens rendered.");

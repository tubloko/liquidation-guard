// End-to-end checks of the landing in the locally installed Chrome (playwright-core). Reads only public pages; the
// example wallets are the links on the landing itself (no address is kept in this file).
//   npm run build && npm run start -- --port 3201
//   node scripts/check-landing.mjs [--base http://localhost:3201] [--only overflow]
// 1. Example links: from the top of the landing, and after scrolling through the story and back, at 1440 and 375,
//    motion on and reduced: the click opens /w/<address>, the new page starts at the TOP with its title visible
//    under the header, positions load, the watchlist is NOT changed, and Back returns to the landing.
// 2. The story's link to the map lands at the top of the map page.
// 3. Story counters: the row never reflows. Across the story's scroll positions at 1440, 1280, 1024 and 375 the
//    row's height and every column's position and width stay constant, and no value is clipped.
// 4. No horizontal overflow at 320–1440 px (phones with a mobile viewport, so a too-wide page shows as a wider layout
//    viewport), at the top and while scrolling through the story and the card deck.
// 5. No uncaught page error or unhandled rejection; failed requests are listed (the Vercel analytics script answers
//    404 on a local server: expected there, and reported separately).
import { chromium } from "playwright-core";

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > -1 ? process.argv[i + 1] : d;
};
const BASE = arg("base", "http://localhost:3201");
const ALL = arg("only") !== "overflow";
const problems = [];
const note = (m) => (problems.push(m), console.error(`  ✗ ${m}`));
const failed = new Map();
const browser = await chromium.launch({ channel: "chrome", headless: true });

const open = async (width, motion) => {
  const ctx = await browser.newContext({ viewport: { width, height: width < 500 ? 812 : 900 }, isMobile: width < 500, hasTouch: width < 500, reducedMotion: motion === "reduced" ? "reduce" : "no-preference" });
  const page = await ctx.newPage();
  const tag = `${width}-${motion}`;
  page.on("pageerror", (e) => note(`${tag}: page error: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && /Uncaught|InvalidStateError|Unhandled/i.test(m.text()) && note(`${tag}: console: ${m.text().slice(0, 160)}`));
  page.on("response", (r) => r.status() >= 400 && failed.set(`${r.status()} ${new URL(r.url()).origin === BASE ? new URL(r.url()).pathname : new URL(r.url()).origin}`, (failed.get(`${r.status()} ${new URL(r.url()).origin === BASE ? new URL(r.url()).pathname : new URL(r.url()).origin}`) ?? 0) + 1));
  await ctx.addInitScript(() => window.addEventListener("unhandledrejection", (e) => console.error("Unhandled rejection: " + (e.reason?.name ?? "") + " " + (e.reason?.message ?? e.reason))));
  return { ctx, page, tag };
};
const storyTo = (page, f) => page.evaluate((v) => {
  const s = document.querySelector(".story"), top = s.getBoundingClientRect().top + scrollY, span = s.offsetHeight - (innerHeight - 56);
  window.scrollTo(0, top - 56 + span * v);
}, f);
const landed = async (page, tag, what) => {
  const s = await page.evaluate(() => {
    const h1 = document.querySelector("main h1")?.getBoundingClientRect();
    return { y: Math.round(scrollY), titleTop: h1 ? Math.round(h1.top) : null, header: document.querySelector("header")?.getBoundingClientRect().bottom ?? 56 };
  });
  if (s.y !== 0) note(`${tag}/${what}: the new page opened scrolled to ${s.y}px`);
  if (s.titleTop === null || s.titleTop < s.header) note(`${tag}/${what}: the page title is not visible under the header (top ${s.titleTop})`);
};

// ---- 1 + 2: example links ------------------------------------------------------------------------------------------
if (ALL) for (const width of [1440, 375])
  for (const motion of ["motion", "reduced"]) {
    const { ctx, page, tag } = await open(width, motion);
    await page.goto(BASE, { waitUntil: "networkidle" });
    const links = page.locator('main a[href^="/w/"]');
    const n = await links.count();
    if (n < 1) note(`${tag}: no example links on the landing`);
    for (let i = 0; i < n; i++) {
      for (const from of ["top", "after-story"]) {
        if (from === "after-story") {
          await storyTo(page, 0.6);
          await page.waitForTimeout(300);
          await page.evaluate(() => window.scrollTo(0, 0));
          await page.waitForTimeout(200);
        }
        const link = links.nth(i);
        const href = await link.getAttribute("href");
        await link.click();
        try {
          await page.waitForURL(`**${href}`, { timeout: 10_000 });
        } catch {
          note(`${tag}/example ${i + 1} (${from}): the click did not navigate`);
          continue;
        }
        await page.locator('[data-testid="board"], [data-testid="board-skeleton"]').first().waitFor({ timeout: 15_000 }).catch(() => note(`${tag}/example ${i + 1} (${from}): no board`));
        await page.waitForTimeout(700);
        await landed(page, tag, `example ${i + 1} (${from})`);
        if (from === "top") {
          // positions (or an honest empty / error state) arrive; the page is still at the top afterwards
          await page.waitForFunction(() => !document.querySelector('[data-card="closest"][data-state="loading"]') && document.querySelector('[data-card="closest"]'), null, { timeout: 45_000 }).catch(() => note(`${tag}/example ${i + 1}: the board never left loading`));
          const st = await page.evaluate(() => ({ closest: document.querySelector('[data-card="closest"]')?.dataset.state, rows: document.querySelectorAll("tr[data-position]").length }));
          console.log(`  ✓ ${tag} example ${i + 1}: closest card ${st.closest}, ${st.rows} position rows`);
        }
        const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("lg:watchlist:v1") ?? "[]").length);
        if (stored !== 0) note(`${tag}/example ${i + 1} (${from}): viewing the example put ${stored} wallet(s) into the watchlist`);
        if (!(await page.locator('[data-testid="add-to-watchlist"]').count())) note(`${tag}/example ${i + 1} (${from}): no "Add to watchlist" button`);
        await page.goBack();
        await page.getByPlaceholder(/wallet address/i).waitFor({ timeout: 10_000 }).catch(() => note(`${tag}/example ${i + 1} (${from}): Back did not return to the landing`));
        await page.waitForTimeout(400);
      }
    }
    // the explicit add works (once, on the first example)
    if (n) {
      await page.evaluate(() => window.scrollTo(0, 0));
      await links.first().click();
      await page.locator('[data-testid="add-to-watchlist"]').click({ timeout: 15_000 }).catch(() => note(`${tag}: could not click Add to watchlist`));
      await page.waitForTimeout(300);
      if ((await page.evaluate(() => JSON.parse(localStorage.getItem("lg:watchlist:v1") ?? "[]").length)) !== 1) note(`${tag}: Add to watchlist did not add the wallet`);
      await page.goBack();
      await page.getByPlaceholder(/wallet address/i).waitFor({ timeout: 10_000 }).catch(() => {});
    }
    // story -> full map lands at the top
    if (motion === "motion") await storyTo(page, 0.5);
    else await page.locator(".story").scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await page.locator('.story a[href="/map/SOL"]').click();
    await page.waitForURL("**/map/SOL", { timeout: 10_000 }).catch(() => note(`${tag}: the story's map link did not navigate`));
    await page.waitForTimeout(900);
    await landed(page, tag, "story -> map");
    // caption 04's button focuses the address field
    await page.goBack();
    await page.getByPlaceholder(/wallet address/i).waitFor({ timeout: 10_000 }).catch(() => {});
    if (motion === "motion") await storyTo(page, 0.95);
    await page.waitForTimeout(400);
    await page.locator(".story .cap.on button", { hasText: "Paste a wallet" }).last().click();
    await page.waitForTimeout(motion === "motion" ? 1200 : 200);
    if ((await page.evaluate(() => document.activeElement?.id)) !== "addr") note(`${tag}: "Paste a wallet" did not focus the address field`);
    console.log(`  ✓ ${tag} example links, map link, paste-a-wallet`);
    await ctx.close();
  }

// ---- 3: counters never reflow ----------------------------------------------------------------------------------------
if (ALL) for (const width of [1440, 1280, 1024, 375]) {
  const { ctx, page, tag } = await open(width, "motion");
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.waitForFunction(() => /\$/.test(document.querySelector('[data-testid="story-price"]')?.textContent ?? ""), null, { timeout: 20_000 }).catch(() => note(`${tag}: the story has no numbers`));
  const seen = new Set();
  let clipped = 0, widest = "";
  for (let i = 0; i <= 40; i++) {
    await storyTo(page, i / 40);
    await page.waitForTimeout(60);
    const m = await page.evaluate(() => {
      const row = document.querySelector('[data-testid="story-counter"]'), r = row.getBoundingClientRect();
      const cols = [...row.children].map((c) => { const b = c.getBoundingClientRect(); return [Math.round(b.left - r.left), Math.round(b.width), Math.round(b.height)]; });
      const vals = [...row.querySelectorAll(".n, .sub")].map((e) => ({ t: e.textContent, clip: e.scrollWidth > e.clientWidth + 1 }));
      return { h: Math.round(r.height), w: Math.round(r.width), cols, vals, stage: Math.round(document.querySelector(".scene").getBoundingClientRect().height) };
    });
    seen.add(JSON.stringify([m.h, m.w, m.cols, m.stage]));
    clipped += m.vals.filter((v) => v.clip).length;
    const line = m.vals.map((v) => v.t).join(" ");
    if (line.length > widest.length) widest = line;
  }
  if (seen.size !== 1) note(`${tag}: the counter row changed layout while scrolling (${seen.size} different layouts: ${[...seen].slice(0, 3).join(" | ")})`);
  if (clipped) note(`${tag}: ${clipped} counter value(s) were clipped`);
  console.log(`  ✓ ${tag} counters: ${seen.size} layout over 41 scroll positions ${[...seen][0]}; widest "${widest}"`);
  await ctx.close();
}
// ---- 4: no horizontal overflow ----------------------------------------------------------------------------------------
// Compared with the width we asked for, not innerWidth: on a phone a too-wide page widens the layout viewport itself.
for (const width of [320, 360, 375, 390, 414, 768, 1024, 1440]) {
  const { ctx, page, tag } = await open(width, "motion");
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.waitForTimeout(800);
  const H = await page.evaluate(() => document.documentElement.scrollHeight);
  let worst = 0, at = 0;
  for (let y = 0; y < H; y += 400) {
    await page.evaluate((v) => window.scrollTo(0, v), y);
    await page.waitForTimeout(60);
    const o = await page.evaluate((w) => Math.max(document.documentElement.scrollWidth, window.innerWidth) - w, width);
    if (o > worst) [worst, at] = [o, y];
  }
  if (worst > 1) note(`${tag}: the page is ${worst}px wider than the window (first seen at scroll ${at})`);
  else console.log(`  ✓ ${tag} no horizontal overflow over ${Math.ceil(H / 400)} scroll positions`);
  await ctx.close();
}
await browser.close();
console.log("\nFailed requests (status path/origin × count):", failed.size ? [...failed.entries()].map(([k, v]) => `${k} ×${v}`).join("; ") : "none");
if (problems.length) {
  console.error(`\n${problems.length} problem(s).`);
  process.exit(1);
}
console.log("All landing checks passed.");

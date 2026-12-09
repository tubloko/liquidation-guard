// Map history screenshots and checks (/map/[symbol] history bar, cascade replay, biggest walls, share link cards) in
// the locally installed Chrome (playwright-core, no browser download).
//
//   NEXT_PUBLIC_DATA_BASE_URL=<data host with history/maps> npm run build && npm run start -- --port 3311
//   node scripts/map-history-screenshots.mjs [--base http://localhost:3311] [--out <dir>] \
//     [--at 2026-12-04T22] [--from 2026-12-04T00 --to 2026-12-04T2310] [--local-data]
//
// --local-data: the data host is a local http:// server (a data-branch clone with the backfilled history/maps); the
// page's CSP lists https data origins only, so the browser context bypasses CSP for these screenshots.
//
// Writes: the stored hour (desktop dark, light, 390 px phone), three frames of the replay and a strip of them, the
// reduced-motion Before / After, the two link cards of the shared URLs, and checks.json (overflow, og:image, totals).
import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > -1 ? process.argv[i + 1] : d;
};
const BASE = arg("base", "http://localhost:3311");
const AT = arg("at", "2026-12-04T22");
const FROM = arg("from", "2026-12-04T00");
const TO = arg("to", "2026-12-04T2310");
const OUT = arg("out", fileURLToPath(new URL("../docs/screenshots/map-history/", import.meta.url)));
mkdirSync(OUT, { recursive: true });
const LOCAL_DATA = process.argv.includes("--local-data");
const checks = {};
const browser = await chromium.launch({ channel: "chrome" });

async function open({ path, width = 1440, height = 1000, theme = "dark", reduced = false }) {
  const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: theme, reducedMotion: reduced ? "reduce" : "no-preference", deviceScaleFactor: 2, bypassCSP: LOCAL_DATA });
  const page = await ctx.newPage();
  await page.goto(BASE + path, { waitUntil: "networkidle" });
  await page.getByTestId("map-history").waitFor();
  return { ctx, page };
}
const card = (page) => page.locator('article[data-card="map"]');
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

// 1. a stored hour
for (const [name, o] of [
  ["at-desktop-dark", {}],
  ["at-desktop-light", { theme: "light" }],
  ["at-phone-390-dark", { width: 390, height: 844 }],
]) {
  const { ctx, page } = await open({ path: `/map/SOL/at/${AT}`, ...o });
  await page.getByTestId("map-time").waitFor();
  await page.waitForTimeout(900);
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: name.includes("phone") });
  checks[name] = { overflowPx: await overflow(page), time: await page.getByTestId("map-time").innerText(), walls: await page.getByTestId("map-walls").locator("li").count() };
  await ctx.close();
}

// 2. the replay: three frames (paused and set through the replay range), and the end totals
{
  const { ctx, page } = await open({ path: `/map/SOL/replay/${FROM}/${TO}` });
  await page.getByTestId("replay-totals").waitFor();
  await page.waitForTimeout(400);
  const range = page.getByLabel("Replay position");
  const frames = [];
  for (const [i, v] of [[1, "0"], [2, "55"], [3, "100"]]) {
    await range.fill(v);
    await page.waitForTimeout(450);
    const f = `${OUT}/replay-frame-${i}.png`;
    await card(page).screenshot({ path: f });
    frames.push(f);
  }
  checks.replay = {
    url: page.url(),
    longs: await page.getByTestId("replay-longs").innerText(),
    shorts: await page.getByTestId("replay-shorts").innerText(),
    time: await page.getByTestId("map-time").innerText(),
    overflowPx: await overflow(page),
  };
  await page.screenshot({ path: `${OUT}/replay-end-desktop-dark.png` });
  // the strip: the three frames side by side, drawn by the browser
  const imgs = frames.map((f) => `data:image/png;base64,${readFileSync(f).toString("base64")}`);
  const strip = await ctx.newPage();
  await strip.setViewportSize({ width: 2400, height: 900 });
  await strip.setContent(
    `<body style="margin:0;background:#07090c;display:flex;gap:16px;padding:16px">${imgs.map((s) => `<img src="${s}" style="width:780px">`).join("")}</body>`,
  );
  await strip.locator("body").screenshot({ path: `${OUT}/replay-strip.png` });
  await ctx.close();
}

// 3. reduced motion: no animation, Before / After
{
  const { ctx, page } = await open({ path: `/map/SOL/replay/${FROM}/${TO}`, reduced: true });
  await page.getByTestId("replay-totals").waitFor();
  await page.waitForTimeout(300);
  checks.reduced = { longsAtOnce: await page.getByTestId("replay-longs").innerText(), hasBeforeAfter: (await page.getByRole("button", { name: "Before" }).count()) === 1 };
  await card(page).screenshot({ path: `${OUT}/replay-reduced-after.png` });
  await page.getByRole("button", { name: "Before" }).click();
  await page.waitForTimeout(300);
  await card(page).screenshot({ path: `${OUT}/replay-reduced-before.png` });
  await ctx.close();
}

// 4. link cards of the shared URLs, and the og:image the pages point to
for (const [name, path] of [
  ["og-replay", `/map/SOL/replay/${FROM}/${TO}`],
  ["og-at", `/map/SOL/at/${AT}`],
]) {
  const html = await (await fetch(BASE + path)).text();
  const og = /<meta property="og:image" content="([^"]+)"/.exec(html)?.[1] ?? null;
  const img = og ? await fetch(og.replace(/^https?:\/\/[^/]+/, BASE)) : null;
  if (img) writeFileSync(`${OUT}/${name}.png`, Buffer.from(await img.arrayBuffer()));
  checks[name] = { ogImage: og, status: img?.status ?? null, cacheControl: img?.headers.get("cache-control") ?? null, title: /<title>([^<]+)<\/title>/.exec(html)?.[1] };
}

writeFileSync(`${OUT}/checks.json`, JSON.stringify(checks, null, 2) + "\n");
console.log(JSON.stringify(checks, null, 2));
await browser.close();

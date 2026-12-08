// Cost of live ticks on the board story (20 synthetic rows) at 4x CPU over an idle window: main-thread time
// (CDP Performance metrics), long tasks, DOM mutations in the Jupiter positions table, and mark requests.
//   npm run build && DESIGN_PREVIEW=1 npm run start -- --port 3201
//   node scripts/measure-ticks.mjs [--base http://localhost:3201] [--seconds 31] [--throttle 4]
import { chromium } from "playwright-core";

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > -1 ? process.argv[i + 1] : d;
};
const BASE = arg("base", "http://localhost:3201");
const SECONDS = Number(arg("seconds", 31));
const RATE = Number(arg("throttle", 4));

const browser = await chromium.launch({ channel: "chrome", headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
let markRequests = 0;
page.on("request", (r) => r.url().includes("/market-stats") && markRequests++);
await page.goto(`${BASE}/design/board?rows=20`, { waitUntil: "domcontentloaded" });
await page.locator('[data-card="jup"] table.pos tbody tr').first().waitFor({ timeout: 30_000 });
await page.waitForTimeout(4000);
await cdp.send("Emulation.setCPUThrottlingRate", { rate: RATE });
await page.evaluate(() => {
  window.__t = { long: [], rowsTouched: 0, nodesReplaced: 0, mutations: 0 };
  new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__t.long.push(Math.round(e.duration)))).observe({ entryTypes: ["longtask"] });
  const body = document.querySelector('[data-card="jup"] table.pos tbody');
  new MutationObserver((ms) => {
    const rows = new Set();
    for (const m of ms) {
      window.__t.mutations++;
      if (m.type === "childList" && [...m.addedNodes, ...m.removedNodes].some((n) => n.nodeName === "TR" || n.nodeName === "TD")) window.__t.nodesReplaced++;
      const tr = (m.target.nodeType === 1 ? m.target : m.target.parentElement)?.closest("tr");
      if (tr) rows.add(tr);
    }
    window.__t.rowsTouched += rows.size;
  }).observe(body, { subtree: true, childList: true, characterData: true, attributes: true });
});
await cdp.send("Performance.enable");
const metrics = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
markRequests = 0;
const m0 = await metrics();
await page.waitForTimeout(SECONDS * 1000);
const m1 = await metrics();
const per = (k) => +(((m1[k] - m0[k]) * 1000) / SECONDS).toFixed(1); // ms of main-thread time per second of wall time
const t = await page.evaluate(() => window.__t);
console.log(JSON.stringify({
  seconds: SECONDS, cpuThrottle: RATE, rows: 20,
  mainThreadMsPerSecond: { task: per("TaskDuration"), script: per("ScriptDuration"), layout: per("LayoutDuration"), style: per("RecalcStyleDuration") },
  longTasksOver50ms: t.long,
  jupiterTable: { domMutations: t.mutations, rowsTouched: t.rowsTouched, rowOrCellNodesReplaced: t.nodesReplaced },
  markRequests, markRequestsPerMinute: +((markRequests / SECONDS) * 60).toFixed(1),
}, null, 2));
await browser.close();

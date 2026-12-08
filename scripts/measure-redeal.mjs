// Stopping-rule measurement (SPEC §8.3): the preset re-deal with a ~20-row positions table at 4x CPU throttle.
// Drives the dev-only board story in the locally installed Chrome (playwright-core) and, for each technique
// (view transition / FLIP via WAAPI), switches the preset several times while recording:
//   - a Chrome trace: compositor frames presented during the motion (DrawFrame) and the longest gap between them;
//   - main-thread: requestAnimationFrame gaps and long tasks (> 50 ms) from the click to the end of the motion;
//   - freeze: click -> "ready" (the synchronous update + snapshot capture / layout, before any frame can move).
//
//   npm run build && DESIGN_PREVIEW=1 npm run start -- --port 3201
//   node scripts/measure-redeal.mjs [--base http://localhost:3201] [--rows 20] [--throttle 4] [--runs 3]
import { chromium } from "playwright-core";

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > -1 ? process.argv[i + 1] : d;
};
const BASE = arg("base", "http://localhost:3201");
const ROWS = Number(arg("rows", 20));
const RATE = Number(arg("throttle", 4));
const RUNS = Number(arg("runs", 3));
const SEQ = ["borrower", "all", "perps"]; // perps -> borrower -> all -> perps
const FRAME = 1000 / 60;

const browser = await chromium.launch({ channel: "chrome", headless: true });
const out = {};
for (const technique of ["vt", "flip"]) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: "no-preference" });
  await ctx.addInitScript(() => {
    try {
      localStorage.setItem("lg:layout:v1", JSON.stringify({ preset: "perps", layouts: {} }));
      localStorage.setItem("lg:motion", "full");
    } catch {}
  });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await page.goto(`${BASE}/design/board?rows=${ROWS}&technique=${technique}`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-card="jup"] table.pos tbody tr').first().waitFor({ timeout: 30_000 });
  await page.waitForTimeout(2500); // deal-in finished, maps loaded
  const tableRows = await page.locator("table.pos tbody tr").count();
  await page.evaluate(() => {
    window.__m = { raf: [], long: [] };
    new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__m.long.push({ start: e.startTime, dur: e.duration }))).observe({ entryTypes: ["longtask"] });
    let last = performance.now();
    const loop = (t) => {
      window.__m.raf.push({ t, d: t - last });
      last = t;
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  });
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: RATE });
  const events = [];
  cdp.on("Tracing.dataCollected", (e) => events.push(...e.value));
  await cdp.send("Tracing.start", { transferMode: "ReportEvents", traceConfig: { includedCategories: ["disabled-by-default-devtools.timeline.frame", "devtools.timeline", "blink.user_timing"] } });
  const runs = [];
  for (let r = 0; r < RUNS; r++)
    for (const p of SEQ) {
      await page.evaluate(() => performance.clearMarks());
      await page.locator(`[data-testid="preset-switch"] [data-preset="${p}"]`).click();
      await page.waitForFunction(() => performance.getEntriesByName("redeal:end").length > 0, null, { timeout: 15_000 });
      runs.push(
        await page.evaluate(() => {
          const m = (n) => performance.getEntriesByName(n)[0]?.startTime;
          const s = m("redeal:start"), rdy = m("redeal:ready"), e = m("redeal:end");
          const raf = window.__m.raf.filter((f) => f.t > s && f.t <= e + 20);
          const anim = raf.filter((f) => f.t > rdy);
          return {
            freezeMs: rdy - s, motionMs: e - rdy,
            rafMaxAll: Math.max(0, ...raf.map((f) => f.d)), rafMaxMotion: Math.max(0, ...anim.map((f) => f.d)),
            rafLateMotion: anim.filter((f) => f.d > 25).length, rafFramesMotion: anim.length,
            longTasks: window.__m.long.filter((l) => l.start + l.dur > s && l.start < e).map((l) => Math.round(l.dur)),
            // 5 s tick landing during the motion must be held: no layout work from it shows up as a long task here
          };
        }),
      );
      await page.waitForTimeout(700);
    }
  const done = new Promise((res) => cdp.once("Tracing.tracingComplete", res));
  await cdp.send("Tracing.end");
  await done;
  // Compositor frames inside each motion window (trace timestamps are in microseconds on the same clock as marks' ts).
  const marks = events.filter((e) => e.cat?.includes("blink.user_timing") && (e.name === "redeal:ready" || e.name === "redeal:end")).sort((a, b) => a.ts - b.ts);
  const draws = events.filter((e) => e.name === "DrawFrame").map((e) => e.ts).sort((a, b) => a - b);
  const windows = [];
  for (let i = 0; i < marks.length; i++) if (marks[i].name === "redeal:ready" && marks[i + 1]?.name === "redeal:end") windows.push([marks[i].ts, marks[i + 1].ts]);
  const comp = windows.map(([a, b]) => {
    const f = draws.filter((t) => t >= a && t <= b);
    const gaps = f.slice(1).map((t, i) => (t - f[i]) / 1000);
    return { frames: f.length, expected: Math.round((b - a) / 1000 / FRAME), maxGapMs: gaps.length ? Math.max(...gaps) : null, dropped: gaps.reduce((n, g) => n + Math.max(0, Math.round(g / FRAME) - 1), 0) };
  });
  const med = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  const max = (xs) => Math.max(...xs);
  out[technique] = {
    tableRows, switches: runs.length,
    freezeMs: { median: +med(runs.map((r) => r.freezeMs)).toFixed(1), max: +max(runs.map((r) => r.freezeMs)).toFixed(1) },
    mainThread: { rafMaxGapInMotionMs: +max(runs.map((r) => r.rafMaxMotion)).toFixed(1), lateRafFramesInMotion: runs.reduce((n, r) => n + r.rafLateMotion, 0), rafFramesInMotion: runs.reduce((n, r) => n + r.rafFramesMotion, 0), longTasksMs: runs.flatMap((r) => r.longTasks) },
    compositor: comp.length ? { framesPresented: comp.reduce((n, c) => n + c.frames, 0), framesExpected: comp.reduce((n, c) => n + c.expected, 0), dropped: comp.reduce((n, c) => n + c.dropped, 0), maxGapMs: +max(comp.map((c) => c.maxGapMs ?? 0)).toFixed(1) } : "no DrawFrame events in the trace",
    perSwitch: runs.map((r, i) => ({ to: SEQ[i % SEQ.length], freezeMs: +r.freezeMs.toFixed(1), motionMs: +r.motionMs.toFixed(0), rafMaxMotion: +r.rafMaxMotion.toFixed(1), comp: comp[i] })),
  };
  await ctx.close();
}
await browser.close();
console.log(JSON.stringify({ rows: ROWS, cpuThrottle: RATE, viewport: "1440x900", chrome: "system, headless", results: out }, null, 2));

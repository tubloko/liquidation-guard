// Ask Krok look: screenshots of every Ask surface in the four themes, desktop 1440 and phone 390 (playwright-core,
// the locally installed Chrome). Run against `next dev` with Ask on (docs/ask.md "Local"; DESIGN_PREVIEW=1 for the card shot).
//   node scripts/ask-look-screenshots.mjs http://localhost:3250 <out dir> [dark,light,ember,graphite] [desktop|phone]
// Ask look screenshots. /api/ask is answered by this script (a canned NDJSON stream): the model is never called.
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";
const BASE = process.argv[2], OUT = process.argv[3], THEMES = (process.argv[4] ?? "dark,light,ember,graphite").split(","), ONLY = process.argv[5];
mkdirSync(OUT, { recursive: true });
const b = await chromium.launch({ channel: "chrome", headless: true });
const problems = [];
const ANSWER = "A Kamino loan is liquidated when its loan-to-value passes the liquidation threshold of its collateral. With SOL collateral at an 80% threshold, a $1,000 loan against $1,600 of SOL liquidates if SOL falls about 22%. Repaying part of the loan or adding collateral moves that price further away.";
const done = { t: "done", text: ANSWER, marks: [{ start: ANSWER.indexOf("80%"), end: ANSWER.indexOf("80%") + 3, status: "estimate" }, { start: ANSWER.indexOf("22%"), end: ANSWER.indexOf("22%") + 3, status: "estimate" }], sources: [], left: 0 };
async function mock(page, mode) {
  await page.unroute("**/api/ask").catch(() => {});
  await page.route("**/api/ask", async (route) => {
    if (mode === "thinking") return; // never answers: the panel stays on its progress line
    const lines = [{ t: "progress", text: "Writing the answer…" }, { t: "text", d: ANSWER }, done].map((x) => JSON.stringify(x)).join("\n") + "\n";
    await route.fulfill({ status: 200, headers: { "content-type": "application/x-ndjson" }, body: lines });
  });
  await page.route("**/api/auth/get-session", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "null" }));
}
const VPS = [{ name: "desktop", width: 1440, height: 900, deviceScaleFactor: 1 }, { name: "phone", width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true }];
for (const vp of VPS) {
  if (ONLY && ONLY !== vp.name) continue;
  for (const theme of THEMES) {
    const { name, ...o } = vp;
    const ctx = await b.newContext({ ...o, viewport: { width: o.width, height: o.height } });
    await ctx.addInitScript((t) => { try { localStorage.setItem("lg:theme", t); } catch {} }, theme);
    await ctx.addInitScript(() => document.addEventListener("DOMContentLoaded", () => { const st = document.createElement("style"); st.textContent = "nextjs-portal{display:none!important}"; document.head.appendChild(st); }));
    const p = await ctx.newPage();
    p.on("pageerror", (e) => problems.push(`${name}/${theme}: ${e.message}`));
    const shot = (s, opt = {}) => p.screenshot({ path: `${OUT}/${s}-${name}-${theme}.png`, ...opt });
    await mock(p, "thinking");
    await p.goto(BASE + "/", { waitUntil: "domcontentloaded" });
    const entry = p.locator('[data-ask="entry"]');
    await entry.waitFor({ timeout: 90000 });
    await p.waitForTimeout(2600);
    // 1. header entry closed (with the first-visit cue) + the home line
    await shot("1-entry-new", { clip: { x: 0, y: 0, width: o.width, height: name === "phone" ? 620 : 560 } });
    const eb = await entry.boundingBox();
    await p.screenshot({ path: `${OUT}/1-entry-crop-${name}-${theme}.png`, clip: { x: Math.max(0, eb.x - 24), y: 0, width: Math.min(o.width - Math.max(0, eb.x - 24), eb.width + 48), height: 56 } });
    // 2. panel, empty
    name === "phone" ? await entry.tap() : await entry.click();
    await p.locator('[data-ask="panel"]').waitFor({ timeout: 60000 });
    await p.waitForTimeout(1200);
    await shot("2-panel-empty");
    // 3. thinking
    await p.locator("#ask-q").fill("How does Kamino liquidate a loan?");
    await p.locator('[data-ask="send"]').click();
    await p.locator('[data-ask="progress"]').waitFor({ timeout: 10000 });
    await p.waitForTimeout(700);
    await shot("3-panel-thinking");
    // 4. answered (new page state: reload, mock answers)
    await p.reload({ waitUntil: "domcontentloaded" });
    await mock(p, "answer");
    await entry.waitFor({ timeout: 60000 });
    await p.waitForTimeout(1500);
    name === "phone" ? await entry.tap() : await entry.click();
    await p.locator("#ask-q").fill("How does Kamino liquidate a loan?");
    await p.locator('[data-ask="send"]').click();
    await p.locator('[data-ask="sources"]').waitFor({ timeout: 10000 }).catch(() => problems.push(`${name}/${theme}: no sources`));
    await p.waitForTimeout(800);
    await shot("4-panel-answered");
    await p.keyboard.press("Escape");
    await p.waitForTimeout(400);
    await shot("5-entry-seen", { clip: { x: 0, y: 0, width: o.width, height: 56 } });
    // 6. ✦ on a card. The chip shows only on the page of a wallet with a Kamino loan (no public example), so for this
    // shot the same markup AskChip renders is placed next to the first "Preview" button of the synthetic board.
    if (name === "desktop") {
      await p.goto(BASE + "/design/board", { waitUntil: "domcontentloaded" });
      await p.waitForTimeout(3500);
      const okInj = await p.evaluate(() => {
        const btn = [...document.querySelectorAll("button")].find((x) => x.textContent.trim() === "Preview");
        if (!btn) return false;
        const chip = document.createElement("button");
        chip.className = "btn btn-ghost btn-xs";
        chip.setAttribute("data-ask", "chip");
        chip.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M10 3.5c.6 3.7 2.8 5.9 6.5 6.5-3.7.6-5.9 2.8-6.5 6.5-.6-3.7-2.8-5.9-6.5-6.5 3.7-.6 5.9-2.8 6.5-6.5Z"/><path d="M18 14.5c.3 1.7 1.3 2.7 3 3-1.7.3-2.7 1.3-3 3-.3-1.7-1.3-2.7-3-3 1.7-.3 2.7-1.3 3-3Z"/></svg><span data-ask="chip-text">Ask</span>';
        btn.after(chip);
        return true;
      });
      const chip = p.locator('[data-ask="chip"]').first();
      if (okInj) {
        const cb = await chip.boundingBox();
        await p.screenshot({ path: `${OUT}/6-card-chip-${name}-${theme}.png`, clip: { x: 160, y: Math.max(0, cb.y - 300), width: 560, height: 350 } });
      } else problems.push(`${name}/${theme}: no Preview button for the chip shot`);
    }
    await ctx.close();
    console.log("ok", name, theme);
  }
}
await b.close();
console.log(problems.length ? "PROBLEMS:\n" + problems.join("\n") : "no page errors");

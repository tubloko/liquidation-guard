// Screenshots of the Hyperliquid action sheet (docs/hyperliquid-actions.md "In the app") in the locally installed Chrome
// (playwright-core). Two public accounts are passed on the command line (never kept here): one with an isolated
// position, one standard account with a cross position and spot USDC. Nothing is ever sent to Hyperliquid's
// /exchange: the run fails if the page POSTs there.
//   1. watch-only: the row's Preview, the add-margin sheet, "What you sign", the reduce tab (1440 px, dark);
//   2. a FAKE EIP-6963 wallet that claims the account (it holds no key): "Sign in wallet" and the one-time key panel
//      appear; for an order or margin change it refuses chain 1337 like MetaMask, then "signs" the key approval with a
//      signature that is not the owner's, and the guard stops there; for a transfer the same; nothing is sent;
//   3. the phone view at 390 px.
//
//   npm run build && npm run start -- --port 3418
//   node scripts/hyperliquid-actions-screenshots.mjs --iso 0x… --cross 0x… --out <dir outside the repo> [--base http://localhost:3418]
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > -1 ? process.argv[i + 1] : d;
};
const BASE = arg("base", "http://localhost:3418");
const ISO = arg("iso")?.toLowerCase();
const CROSS = arg("cross")?.toLowerCase();
const OUT = arg("out");
if (!ISO || !CROSS || !OUT || ![ISO, CROSS].every((a) => /^0x[0-9a-f]{40}$/.test(a))) {
  console.error("pass --iso 0x… --cross 0x… --out <folder outside the repo>");
  process.exit(2);
}
mkdirSync(OUT, { recursive: true });
const exchangePosts = [];
const browser = await chromium.launch({ channel: "chrome", headless: true });

/** A fake injected wallet announcing itself over EIP-6963. It has no key: it can never produce the owner's signature. */
const fakeWallet = (address) => {
  const listeners = {};
  const provider = {
    request: async ({ method, params }) => {
      if (method === "eth_requestAccounts" || method === "eth_accounts") return [address];
      if (method === "eth_chainId") return "0xa4b1";
      if (method === "eth_signTypedData_v4") {
        const t = JSON.parse(params[1]);
        if (t.domain.chainId === 1337) throw Object.assign(new Error('Provided chainId "1337" must match the active chainId "42161"'), { code: -32603 });
        return "0x" + "11".repeat(32) + "22".repeat(32) + "1b";
      }
      throw new Error(`unsupported ${method}`);
    },
    on: (e, f) => ((listeners[e] ??= []).push(f)),
    removeListener: () => {},
  };
  const announce = () => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: Object.freeze({ info: { uuid: "fake-1", name: "Test wallet", icon: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>", rdns: "test.fake" }, provider }) }));
  window.addEventListener("eip6963:requestProvider", announce);
};

async function context(opts, wallet) {
  const ctx = await browser.newContext({ colorScheme: "dark", reducedMotion: "reduce", ...opts });
  await ctx.addInitScript(() => {
    try {
      localStorage.setItem("lg:theme", "dark");
    } catch {}
  });
  if (wallet) await ctx.addInitScript(fakeWallet, wallet);
  ctx.on("request", (r) => r.url().startsWith("https://api.hyperliquid.xyz/exchange") && exchangePosts.push(r.method()));
  return ctx;
}
const shot = async (page, name, el) => {
  await page.waitForTimeout(400);
  await (el ?? page).screenshot({ path: `${OUT}/${name}.png`, ...(el ? {} : { fullPage: false }) });
  console.log(`  ${name}.png`);
};
const sheet = (page) => page.locator('[data-testid="hl-action-sheet"]');
const openRow = async (page, label) => {
  await page.goto(`${BASE}/w/${label}`, { waitUntil: "networkidle" });
  const row = page.locator('[data-position*="|hl:"]').first();
  await row.waitFor({ timeout: 30_000 });
  return row;
};

// ---- 1. watch-only, isolated --------------------------------------------------------------------------------------
{
  const ctx = await context({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const row = await openRow(page, ISO);
  await row.scrollIntoViewIfNeeded();
  await shot(page, "01-row-preview-watch-only", row);
  await row.getByRole("button", { name: /Preview/ }).click();
  await sheet(page).waitFor();
  await page.getByText("available").waitFor({ timeout: 20_000 });
  await shot(page, "02-sheet-add-margin-isolated-watch-only");
  const chip = sheet(page).getByRole("button", { name: /^To \d+%/ }).first();
  if (await chip.count()) await chip.click();
  else await page.fill("#hl-amount", "100");
  await sheet(page).getByRole("button", { name: "Review" }).click();
  await sheet(page).getByText("What you sign").waitFor({ timeout: 20_000 });
  await shot(page, "03-what-you-sign-add-margin-watch-only");
  await sheet(page).getByRole("tab", { name: "Reduce" }).click();
  await sheet(page).getByRole("button", { name: "50%" }).click();
  await sheet(page).getByRole("button", { name: "Review" }).click();
  await sheet(page).getByText("What you sign").waitFor({ timeout: 20_000 });
  await sheet(page).locator("details summary").click();
  await shot(page, "04-what-you-sign-reduce-exact-data");
  await ctx.close();
}

// ---- 2. fake wallet claiming the account ----------------------------------------------------------------------------
{
  const ctx = await context({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2 }, ISO);
  const page = await ctx.newPage();
  const row = await openRow(page, ISO);
  await row.getByRole("button", { name: /Preview/ }).click();
  await sheet(page).waitFor();
  await page.getByText("available").waitFor({ timeout: 20_000 });
  await page.fill("#hl-amount", "10");
  await sheet(page).getByRole("button", { name: "Review" }).click();
  await sheet(page).getByRole("button", { name: /Connect Test wallet/ }).click();
  await sheet(page).getByRole("button", { name: /Sign in wallet/ }).waitFor({ timeout: 10_000 });
  await shot(page, "05-owner-connected-sign-button");
  await sheet(page).locator('[data-testid="hl-one-time-key"]').scrollIntoViewIfNeeded();
  await shot(page, "05b-one-time-key-panel", sheet(page).locator('[data-testid="hl-one-time-key"]'));
  await sheet(page).getByRole("button", { name: /Sign in wallet/ }).click();
  await sheet(page).getByText(/not signed by the position's owner/).first().waitFor({ timeout: 10_000 });
  await shot(page, "06-approval-not-owner-refused");
  await ctx.close();
}
{
  const ctx = await context({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2 }, CROSS);
  const page = await ctx.newPage();
  const row = await openRow(page, CROSS);
  await row.getByRole("button", { name: /Preview/ }).click();
  await sheet(page).waitFor();
  await sheet(page).getByText(/Move USDC from spot|deposit USDC/).first().waitFor({ timeout: 20_000 });
  await shot(page, "07-cross-add-margin-spot-to-perps");
  if (await page.locator("#hl-amount").count()) {
    await page.fill("#hl-amount", "10");
    await sheet(page).getByRole("button", { name: "Review" }).click();
    await sheet(page).getByRole("button", { name: /Connect Test wallet/ }).click();
    await sheet(page).getByRole("button", { name: /Sign in wallet/ }).click();
    await sheet(page).getByText(/Nothing was sent/).first().waitFor({ timeout: 10_000 });
    await shot(page, "08-guard-refuses-signature-not-owner");
  }
  await ctx.close();
}

// ---- 3. phone -----------------------------------------------------------------------------------------------------
{
  const ctx = await context({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/w/${ISO}`, { waitUntil: "networkidle" });
  await page.locator('[data-testid="phone-top"]').waitFor({ timeout: 30_000 });
  await shot(page, "09-phone-top-preview");
  await page.locator('[data-testid="phone-action"]').click();
  await sheet(page).waitFor();
  await page.getByText("available").waitFor({ timeout: 20_000 });
  await shot(page, "10-phone-sheet");
  await ctx.close();
}

await browser.close();
console.log(`POSTs to /exchange: ${exchangePosts.length}`);
if (exchangePosts.length) process.exit(1);

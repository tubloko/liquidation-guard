// Parity check of the PER-WALLET lending reader (packages/core/src/lending/wallet.ts: discover + readWallets, the code the cockpit
// and the Telegram worker run) against each protocol's own numbers, read at the same moment. Local tool: never run
// in CI; prints rows numbered and shortened (no wallet or account address is printed or written).
//   Kamino      : api.kamino.finance /kamino-market/<market>/users/<owner>/obligations (refreshedStats)
//   marginfi    : the program itself: simulated lending_account_pulse_health (nothing signed or sent), HealthCache A/L
//   Jupiter Lend: lite-api.jup.ag /lend/v1/borrow/positions?users=<owner> amounts and /borrow/vaults oracle prices
// Wallets are sampled at spaced ranks of each protocol's borrowers (owners are read here, used, and dropped).
// Falsifiable checks (PASS / FAIL per row):
//   Kamino   |LTV ours - API| <= 0.002 and |liq. LTV ours - API| <= 0.002 (absolute; the API prices at a slightly newer
//            oracle than the reserve's cached price); SOL liquidation price within 0.2 % of the API-implied one.
//   marginfi A and L within 0.3 % of the program's (oracle moves between our read and the simulated slot).
//   JL       liquidation collateral price (debt per collateral) within 0.3 % of the API amounts; SOL liquidation
//            price within 0.5 % of the one implied by Jupiter Lend's own oracle (we price with Kamino reserves).
//
//   npx tsx scripts/lending-wallet-parity.ts [--n 12] [--only kamino,marginfi,jlend] [--json out.json]
import fs from "node:fs";
import { createHash } from "node:crypto";
import { ComputeBudgetProgram, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { rpc } from "../lib/rpc/client";
import { b58decode, b58encode } from "@kroklabs/core/tx/base58";
import { solLiquidation, type Exposure } from "@kroklabs/core/lending/exposure";
import * as K from "@kroklabs/core/lending/kamino";
import * as M from "@kroklabs/core/lending/marginfi";
import * as J from "@kroklabs/core/lending/jlend";
import { discover, newReadCache, readWallets, TOKEN_PROGRAM, type LendingIo, type LendingPosition } from "@kroklabs/core/lending/wallet";

const args = process.argv.slice(2);
const arg = (k: string) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : undefined;
};
const N = Number(arg("--n") ?? 12);
const ONLY = (arg("--only") ?? "kamino,marginfi,jlend").split(",");
const URL_ = process.env.LENDING_RPC_URL?.trim() || "https://api.mainnet-beta.solana.com";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const dec = (s: string) => new Uint8Array(Buffer.from(s, "base64"));
const pct = (a: number, b: number) => (Number.isFinite(a) && Number.isFinite(b) && b ? ((a / b - 1) * 100).toFixed(3) + "%" : "n/a");
const rel = (a: number, b: number) => Math.abs(a / b - 1);
const band = (usd: number) => (usd >= 1e7 ? "≥ $10M" : usd >= 1e6 ? "$1M–10M" : usd >= 1e5 ? "$100k–1M" : usd >= 1e4 ? "$10k–100k" : usd >= 1e3 ? "$1k–10k" : "< $1k");
const rows: Record<string, unknown>[] = [];

let calls = { gpa: 0, gma: 0, tok: 0 };
const io: LendingIo = {
  async gpa(program, filters, slice) {
    calls.gpa++;
    const r = await rpc<{ pubkey: string; account: { data: [string, string] } }[]>("getProgramAccounts", [program, { encoding: "base64", commitment: "confirmed", filters, dataSlice: slice }], { url: URL_, minGapMs: 400 });
    return r.map((a) => ({ pubkey: a.pubkey, data: dec(a.account.data[0]) }));
  },
  async tokenAccounts(owner) {
    calls.tok++;
    const r = await rpc<{ value: { account: { data: [string, string] } }[] }>("getTokenAccountsByOwner", [owner, { programId: TOKEN_PROGRAM }, { encoding: "base64", commitment: "confirmed", dataSlice: { offset: 0, length: 72 } }], { url: URL_, minGapMs: 400 });
    return r.value.map((a) => dec(a.account.data[0]));
  },
  async gma(keys) {
    const out: (Uint8Array | null)[] = [];
    for (let i = 0; i < keys.length; i += 100) {
      calls.gma++;
      const r = await rpc<{ value: ({ data: [string, string] } | null)[] }>("getMultipleAccounts", [keys.slice(i, i + 100), { encoding: "base64", commitment: "confirmed" }], { url: URL_, minGapMs: 400 });
      for (const v of r.value) out.push(v ? dec(v.data[0]) : null);
    }
    return out;
  },
};
async function getJson(url: string): Promise<any> {
  for (let i = 0; i < 3; i++) {
    const r = await fetch(url, { headers: { accept: "application/json" } }).catch(() => null);
    if (r?.ok) return r.json();
    await sleep(1500 * (i + 1));
  }
  return null;
}
/** Reads one wallet with the app's own path; returns its positions and the calls it took. */
async function ours(owner: string): Promise<{ positions: LendingPosition[]; failed: object; calls: typeof calls }> {
  calls = { gpa: 0, gma: 0, tok: 0 };
  const d = await discover(owner, io);
  const r = await readWallets([{ owner, discovery: d }], io, newReadCache());
  return { positions: r.wallets[owner].positions, failed: r.wallets[owner].failed, calls: { ...calls } };
}
/** Owners at spaced ranks of a sorted list (deterministic). */
const spaced = <T>(xs: T[], n: number) => Array.from({ length: Math.min(n, xs.length) }, (_, i) => xs[Math.floor(((i + 0.5) * xs.length) / Math.min(n, xs.length))]);
const solKind = (p: LendingPosition) => p.trigger === "sol-down" || p.trigger === "sol-up";

// ---- Kamino ---------------------------------------------------------------------------------------------------------
/** `market`: the main market (SOL-triggered positions only), or another market (every position with a health). */
async function kamino(market = K.KAMINO_MAIN_MARKET, tag = "K", want = N) {
  const main = market === K.KAMINO_MAIN_MARKET;
  const obl = await io.gpa(K.KLEND_PROGRAM, [{ dataSize: K.OBLIGATION_SIZE }, { memcmp: { offset: 32, bytes: market } }, K.HAS_DEBT_FILTER], { offset: 64, length: 32 });
  const owners = spaced([...new Set(obl.map((a) => b58encode(a.data)))].sort(), want * 3);
  let n = 0;
  for (const owner of owners) {
    if (n >= want) break;
    const o = await ours(owner);
    const mine = o.positions.filter((p) => p.protocol === "kamino" && p.marketAddress === market && (main ? solKind(p) : p.health !== null));
    if (!mine.length) continue;
    const api = await getJson(`https://api.kamino.finance/kamino-market/${market}/users/${owner}/obligations?env=mainnet-beta`);
    for (const p of mine) {
      const st = Array.isArray(api) ? api.find((x: any) => x.obligationAddress === p.account)?.refreshedStats : null;
      n++;
      let apiLiq = NaN;
      if (st && p.solPrice) {
        // API totals split into SOL / non-SOL legs in our proportions (as scripts/lending-parity.ts)
        const e = rebuild(p.exposure!, Number(st.borrowLiquidationLimit), Number(st.userTotalBorrowBorrowFactorAdjusted));
        const l = solLiquidation(e, p.solPrice);
        apiLiq = l.kind === "down" || l.kind === "up" ? l.liq : NaN;
      }
      const ltvD = st ? Math.abs(p.ltv! - Number(st.loanToValue)) : NaN;
      const lltvD = st ? Math.abs(p.liqLtv! - Number(st.liquidationLtv)) : NaN;
      const liqD = solKind(p) ? rel(p.liqPrice!, apiLiq) : 0;
      rows.push({
        protocol: main ? "kamino" : "kamino-other", row: `${tag}${n}`, side: p.trigger, debt: band(p.debtUsd), legs: `${p.collateral.length}c/${p.debt.length}d`,
        priceAgeS: p.priceAgeS, depositDiff: st ? pct(p.collateralUsd, Number(st.userTotalDeposit)) : "n/a", debtDiff: st ? pct(p.debtUsd, Number(st.userTotalBorrow)) : "n/a",
        ltvDiff: Number.isFinite(ltvD) ? ltvD.toFixed(4) : "n/a", liqLtvDiff: Number.isFinite(lltvD) ? lltvD.toFixed(4) : "n/a", liqPriceDiff: pct(p.liqPrice!, apiLiq),
        calls: `${o.calls.gpa} gPA + ${o.calls.tok} tok + ${o.calls.gma} gMA`,
        pass: st ? (ltvD <= 0.002 && lltvD <= 0.002 && liqD <= 0.002 ? "PASS" : "FAIL") : "no ref",
      });
      await sleep(300);
    }
  }
}
/** The largest other Kamino markets by obligations with debt, a few positions each (market addresses shortened). */
async function kaminoOther() {
  const all = await io.gpa(K.KLEND_PROGRAM, [{ dataSize: K.OBLIGATION_SIZE }, K.HAS_DEBT_FILTER], { offset: 32, length: 32 });
  const count = new Map<string, number>();
  for (const a of all) {
    const m = b58encode(a.data);
    if (m !== K.KAMINO_MAIN_MARKET) count.set(m, (count.get(m) ?? 0) + 1);
  }
  const top = [...count].sort((a, b) => b[1] - a[1]).slice(0, Number(arg("--markets") ?? 3));
  for (const [i, [m, c]] of top.entries()) {
    console.log(`other market ${i + 1}: ${m.slice(0, 4)}…, ${c} obligations with debt`);
    await kamino(m, `KO${i + 1}.`, Number(arg("--per-market") ?? 4));
  }
}
/** The protocol's weighted totals split into SOL / non-SOL legs in our weighted proportions (as scripts/lending-parity.ts). */
function rebuild(e: Exposure, wColl: number, wDebt: number): Exposure {
  const U = e.collSol + e.collOther, D = e.debtSol + e.debtOther;
  return { collSol: (wColl * e.collSol) / U, collOther: (wColl * e.collOther) / U, debtSol: (wDebt * e.debtSol) / D, debtOther: (wDebt * e.debtOther) / D, debtUsd: e.debtUsd, collateralUsd: e.collateralUsd };
}

// ---- marginfi -------------------------------------------------------------------------------------------------------
const PULSE = createHash("sha256").update("global:lending_account_pulse_health").digest().subarray(0, 8);
const N_ORACLE: Record<string, number> = { PythPushOracle: 1, Scope: 1, Fixed: 0, KaminoPythPush: 2, PythLST: 2, PythMSOL: 2, JuplendPythPull: 2, ScopeJuplend: 2, StakedWithPythPush: 3 };
const cmpDesc = (x: string, y: string) => {
  const a = b58decode(x), b = b58decode(y);
  for (let i = 0; i < 32; i++) if (a[i] !== b[i]) return b[i] - a[i];
  return 0;
};
async function pulse(key: string, acct: M.MAccount, banks: Map<string, M.MBank>, payer: string): Promise<{ A: number; L: number }> {
  const metas = [{ pubkey: new PublicKey(key), isSigner: false, isWritable: true }, { pubkey: new PublicKey(M.MARGINFI_GROUP), isSigner: false, isWritable: false }];
  for (const bk of acct.balances.map((b) => b.bank).sort(cmpDesc)) {
    const B = banks.get(bk)!;
    metas.push({ pubkey: new PublicKey(bk), isSigner: false, isWritable: false });
    for (const o of B.oracleKeys.slice(0, N_ORACLE[B.setup] ?? 0)) metas.push({ pubkey: new PublicKey(o), isSigner: false, isWritable: false });
  }
  const tx = new Transaction();
  tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }));
  tx.add(new TransactionInstruction({ programId: new PublicKey(M.MARGINFI_PROGRAM), keys: metas, data: Buffer.from(PULSE) }));
  tx.feePayer = new PublicKey(payer);
  tx.recentBlockhash = "11111111111111111111111111111111";
  const raw = tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
  const r = await rpc<{ value: { err: unknown; accounts: ({ data: [string, string] } | null)[] } }>(
    "simulateTransaction",
    [raw, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", accounts: { encoding: "base64", addresses: [key] } }],
    { url: URL_, minGapMs: 400 },
  );
  if (r.value.err) return { A: NaN, L: NaN };
  const hc = M.parseHealthCache(dec(r.value.accounts[0]!.data[0]));
  return { A: hc.assetMaint, L: hc.liabMaint };
}
async function marginfi() {
  const acc = await io.gpa(M.MARGINFI_PROGRAM, [{ dataSize: M.ACCOUNT_SIZE }, { memcmp: { offset: 8, bytes: M.MARGINFI_GROUP } }], { offset: 40, length: 32 });
  const owners = spaced([...new Set(acc.map((a) => b58encode(a.data)))].sort(), N * 8);
  let n = 0;
  for (const owner of owners) {
    if (n >= N) break;
    const o = await ours(owner);
    const mine = o.positions.filter((p) => p.protocol === "marginfi" && p.health !== null);
    if (!mine.length) continue;
    const full = await io.gma(mine.map((p) => p.account));
    for (const [i, p] of mine.entries()) {
      const acct = M.parseAccount(full[i]!);
      const banks = new Map<string, M.MBank>();
      const bb = await io.gma(acct.balances.map((b) => b.bank));
      acct.balances.forEach((b, j) => banks.set(b.bank, M.parseBank(b.bank, bb[j]!)));
      if ([...banks.values()].some((b) => /^Kamino/.test(b.setup))) continue; // Kamino-wrapped banks need a same-slot reserve refresh
      const prog = await pulse(p.account, acct, banks, owner);
      const ex = p.exposure!;
      const A = ex.collSol + ex.collOther, L = ex.debtSol + ex.debtOther;
      n++;
      rows.push({
        protocol: "marginfi", row: `M${n}`, side: p.trigger, debt: band(p.debtUsd), setups: [...new Set([...banks.values()].map((b) => b.setup))].join("+"),
        aDiff: pct(A, prog.A), lDiff: pct(L, prog.L), healthOurs: p.health!.toFixed(4), healthProg: (prog.A / prog.L).toFixed(4),
        calls: `${o.calls.gpa} gPA + ${o.calls.tok} tok + ${o.calls.gma} gMA`,
        pass: Number.isFinite(prog.A) ? (rel(A, prog.A) <= 0.003 && rel(L, prog.L) <= 0.003 ? "PASS" : "FAIL") : "no ref",
      });
    }
  }
}
// ---- Jupiter Lend ---------------------------------------------------------------------------------------------------
async function jlend() {
  const vaultsApi = new Map<number, any>(((await getJson("https://lite-api.jup.ag/lend/v1/borrow/vaults")) ?? []).map((v: any) => [Number(v.id), v]));
  const picks: { mint: string }[] = [];
  for (const vid of [1, 2, 3, 7, 10, 12]) {
    const r = await io.gpa(J.JLEND_VAULTS_PROGRAM, [{ memcmp: { offset: 0, bytes: J.DISC.position } }, { memcmp: { offset: 8, bytes: b58encode(new Uint8Array([vid, 0])) } }], { offset: 0, length: 71 });
    const withDebt = r.map((a) => ({ p: J.parsePosition(a.data), mint: b58encode(a.data.subarray(14, 46)) })).filter((x) => !x.p.supplyOnly && x.p.tick !== J.MIN_TICK);
    picks.push(...spaced(withDebt.sort((a, b) => Number(b.p.supplyRaw - a.p.supplyRaw)), Math.ceil(N / 3)));
  }
  let n = 0;
  for (const x of picks) {
    if (n >= N) break;
    const tas = await rpc<{ account: { data: [string, string] } }[]>(
      "getProgramAccounts",
      [TOKEN_PROGRAM, { encoding: "base64", dataSlice: { offset: 32, length: 32 }, filters: [{ dataSize: 165 }, { memcmp: { offset: 0, bytes: x.mint } }, { memcmp: { offset: 64, bytes: "Ahg1opVcGX" } }] }],
      { url: URL_, minGapMs: 400 },
    ).catch(() => []);
    if (!tas[0]) continue;
    const owner = b58encode(dec(tas[0].account.data[0]));
    const o = await ours(owner);
    const api = await getJson(`https://lite-api.jup.ag/lend/v1/borrow/positions?users=${owner}`);
    for (const p of o.positions.filter((q) => q.protocol === "jlend" && q.health !== null)) {
      const [pb] = await io.gma([p.account]);
      const pos = J.parsePosition(pb!);
      const a = Array.isArray(api) ? api.find((y: any) => Number(y.vaultId) === pos.vaultId && Number(y.id) === pos.nftId) : null;
      const vq = vaultsApi.get(pos.vaultId);
      if (!a || !vq) continue;
      n++;
      const sd = Number(vq.supplyToken.decimals), bd = Number(vq.borrowToken.decimals);
      // liquidation collateral price in debt tokens per collateral token: ours from LTV / LT x amounts
      const oursP = (p.ltv! / p.liqLtv!) * (p.collateralUsd / p.collateral[0].amount) / (p.debtUsd / p.debt[0].amount);
      const apiP = ((Number(a.borrow) + Number(a.dustBorrow)) / 10 ** bd) / (Number(a.supply) / 10 ** sd) / p.liqLtv!;
      // SOL liquidation price implied by JL's oracle: same k, oracle (debt per collateral) instead of our price ratio
      const oracle = Number(vq.oraclePriceLiquidate) / 1e15; // debt per collateral, both normalised (as scripts/lending-parity.ts)
      const ourRatio = (p.collateralUsd / p.collateral[0].amount) / (p.debtUsd / p.debt[0].amount);
      let jlLiq = NaN;
      if (p.liqPrice && p.solPrice) {
        const kOurs = p.liqPrice / p.solPrice;
        const kJl = p.trigger === "sol-down" ? kOurs * (ourRatio / oracle) : kOurs / (ourRatio / oracle);
        jlLiq = p.solPrice * kJl;
      }
      rows.push({
        protocol: "jlend", row: `J${n}`, vault: `${pos.vaultId} ${p.collateral[0].symbol}/${p.debt[0].symbol}`, side: p.trigger, debt: band(p.debtUsd),
        debtDiff: pct(p.debt[0].amount, Number(a.borrow) / 10 ** bd), liqColPxDiff: pct(oursP, apiP), solLiqVsJlOracle: pct(p.liqPrice ?? NaN, jlLiq), ourPriceVsJlOracle: pct(ourRatio, oracle),
        calls: `${o.calls.gpa} gPA + ${o.calls.tok} tok + ${o.calls.gma} gMA`,
        pass: rel(oursP, apiP) <= 0.003 && (!p.liqPrice || rel(p.liqPrice, jlLiq) <= 0.005) ? "PASS" : "FAIL",
      });
      await sleep(300);
    }
  }
}

async function main() {
  if (ONLY.includes("kamino")) await kamino();
  if (ONLY.includes("kamino-other")) await kaminoOther();
  if (ONLY.includes("marginfi")) await marginfi();
  if (ONLY.includes("jlend")) await jlend();
  console.table(rows);
  const by = (p: string) => rows.filter((r) => r.protocol === p);
  for (const p of ["kamino", "kamino-other", "marginfi", "jlend"]) console.log(`${p}: ${by(p).filter((r) => r.pass === "PASS").length} PASS / ${by(p).filter((r) => r.pass === "FAIL").length} FAIL / ${by(p).filter((r) => r.pass === "no ref").length} no reference`);
  const out = arg("--json");
  if (out) fs.writeFileSync(out, JSON.stringify(rows, null, 1));
}
main().catch((e) => {
  console.error(String(e?.message ?? e).replace(/https?:\/\/[^\s"')]+/g, "[url]"));
  process.exit(1);
});

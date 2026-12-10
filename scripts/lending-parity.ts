// Parity check for the lending levels (local tool, never run in CI; prints shortened addresses only).
// For the largest SOL-exposed borrowers of each protocol, compares our decoder with the protocol's own numbers:
//   Kamino      : api.kamino.finance /kamino-market/<market>/users/<owner>/obligations (refreshedStats)
//   marginfi    : the program itself: a simulated lending_account_pulse_health (nothing signed or sent) writes the
//                 maintenance asset / liability values at current prices into the account's HealthCache
//   Jupiter Lend: lite-api.jup.ag /lend/v1/borrow/positions?users=<owner> and /borrow/vaults (oracle price): validation
//                 only, run by hand; nothing from these APIs is stored, published or re-served.
//
//   npx tsx scripts/lending-parity.ts [--n 12] [--only kamino,marginfi,jlend] [--json out.json]
import fs from "node:fs";
import zlib from "node:zlib";
import { rpc } from "../lib/rpc/client";
import { solLiquidation, type Exposure } from "@kroklabs/core/lending/exposure";
import { SOL_MINT } from "@kroklabs/core/lending/groups";
import * as K from "@kroklabs/core/lending/kamino";
import * as M from "@kroklabs/core/lending/marginfi";
import * as J from "@kroklabs/core/lending/jlend";
import { b58decode, b58encode } from "@kroklabs/core/tx/base58";
import { createHash } from "node:crypto";
import { ComputeBudgetProgram, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";

const args = process.argv.slice(2);
const arg = (k: string) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : undefined;
};
const N = Number(arg("--n") ?? 12);
const ONLY = (arg("--only") ?? "kamino,marginfi,jlend").split(",");
const URL_ = process.env.LENDING_RPC_URL?.trim() || "https://api.mainnet-beta.solana.com";
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const decode = (d: [string, string]) => new Uint8Array(d[1] === "base64+zstd" ? zlib.zstdDecompressSync(Buffer.from(d[0], "base64")) : Buffer.from(d[0], "base64"));
async function gpa(program: string, filters: unknown[], slice?: { offset: number; length: number }) {
  const cfg: Record<string, unknown> = { encoding: "base64+zstd", commitment: "confirmed", filters };
  if (slice) cfg.dataSlice = slice;
  const r = await rpc<{ pubkey: string; account: { data: [string, string] } }[]>("getProgramAccounts", [program, cfg], { url: URL_, minGapMs: 1500 });
  return r.map((a) => ({ pubkey: a.pubkey, data: decode(a.account.data) }));
}
async function gma(keys: string[]) {
  const out = new Map<string, Uint8Array | null>();
  for (let i = 0; i < keys.length; i += 100) {
    const c = keys.slice(i, i + 100);
    const r = await rpc<{ value: ({ data: [string, string] } | null)[] }>("getMultipleAccounts", [c, { encoding: "base64+zstd" }], { url: URL_, minGapMs: 1500 });
    r.value.forEach((v, j) => out.set(c[j], v ? decode(v.data) : null));
  }
  return out;
}
async function getJson(url: string): Promise<any> {
  for (let i = 0; i < 3; i++) {
    const r = await fetch(url, { headers: { accept: "application/json" } });
    if (r.ok) return r.json();
    await sleep(1500 * (i + 1));
  }
  return null;
}
const pct = (a: number, b: number) => (b ? ((a / b - 1) * 100).toFixed(2) + "%" : "n/a");
const rows: Record<string, unknown>[] = [];

function liqOf(e: Exposure, ref: number) {
  const r = solLiquidation(e, ref);
  return r.kind === "down" || r.kind === "up" ? { kind: r.kind, liq: r.liq } : { kind: r.kind, liq: NaN };
}

// ---- Kamino ---------------------------------------------------------------------------------------------------------
async function kamino() {
  const res = await gpa(K.KLEND_PROGRAM, [{ dataSize: K.RESERVE_SIZE }, { memcmp: { offset: 32, bytes: K.KAMINO_MAIN_MARKET } }]);
  const reserves = new Map(res.map((a) => [a.pubkey, K.parseReserve(a.pubkey, a.data)]));
  const groups = K.parseElevationGroups((await gma([K.KAMINO_MAIN_MARKET])).get(K.KAMINO_MAIN_MARKET)!);
  const sol = [...reserves.values()].filter((r) => r.mint === SOL_MINT).sort((a, b) => b.priceTs - a.priceTs)[0];
  const obl = await gpa(K.KLEND_PROGRAM, [{ dataSize: K.OBLIGATION_SIZE }, { memcmp: { offset: 32, bytes: K.KAMINO_MAIN_MARKET } }, K.HAS_DEBT_FILTER], K.OBLIGATION_SLICE);
  const cands = obl
    .map((a) => ({ key: a.pubkey, r: K.kaminoExposure(K.parseObligation(a.data), reserves, groups, sol.price) }))
    .filter((x): x is { key: string; r: Extract<K.KaminoResult, { ok: true }> } => x.r.ok)
    .map((x) => ({ key: x.key, e: x.r.exposure, l: liqOf(x.r.exposure, sol.price) }))
    .filter((x) => x.l.kind === "down" || x.l.kind === "up")
    .sort((a, b) => b.e.debtUsd - a.e.debtUsd);
  // the largest N plus a few mid-size ones (rank 200, 1000, 3000) so parity is not only whales
  const pick = [...cands.slice(0, N), ...[200, 1000, 3000].map((i) => cands[i]).filter(Boolean)];
  const full = await gma(pick.map((p) => p.key));
  for (const p of pick) {
    const b = full.get(p.key)!;
    const owner = b58encode(b.subarray(64, 96));
    const api = await getJson(`https://api.kamino.finance/kamino-market/${K.KAMINO_MAIN_MARKET}/users/${owner}/obligations?env=mainnet-beta`);
    const o = Array.isArray(api) ? api.find((x: any) => x.obligationAddress === p.key) : null;
    const st = o?.refreshedStats;
    const ours = K.kaminoHealth(p.e);
    // Liquidation price from Kamino's own refreshed totals (unhealthy borrow value = borrowLiquidationLimit,
    // borrow-factor-adjusted debt), split into SOL / non-SOL legs in our proportions (the API gives totals only).
    let apiLiq = NaN;
    if (st) {
      const U = p.e.collSol + p.e.collOther;
      const D = p.e.debtSol + p.e.debtOther;
      const au = Number(st.borrowLiquidationLimit);
      const ad = Number(st.userTotalBorrowBorrowFactorAdjusted);
      const e: Exposure = {
        collSol: U ? (au * p.e.collSol) / U : 0, collOther: U ? (au * p.e.collOther) / U : 0,
        debtSol: D ? (ad * p.e.debtSol) / D : 0, debtOther: D ? (ad * p.e.debtOther) / D : 0,
        debtUsd: Number(st.userTotalBorrow), collateralUsd: Number(st.userTotalDeposit),
      };
      apiLiq = liqOf(e, sol.price).liq;
    }
    rows.push({
      protocol: "kamino", id: short(p.key), side: p.l.kind, debtUsd: Math.round(p.e.debtUsd),
      oursDeposit: Math.round(p.e.collateralUsd), apiDeposit: st ? Math.round(Number(st.userTotalDeposit)) : null,
      apiDebt: st ? Math.round(Number(st.userTotalBorrow)) : null,
      oursLtv: +ours.ltv.toFixed(4), apiLtv: st ? +Number(st.loanToValue).toFixed(4) : null,
      oursLiqLtv: +ours.liquidationLtv.toFixed(4), apiLiqLtv: st ? +Number(st.liquidationLtv).toFixed(4) : null,
      oursLiq: +p.l.liq.toFixed(3), apiLiq: Number.isFinite(apiLiq) ? +apiLiq.toFixed(3) : null,
      liqDiff: Number.isFinite(apiLiq) ? pct(p.l.liq, apiLiq) : "n/a",
    });
    await sleep(400);
  }
}

// ---- marginfi -------------------------------------------------------------------------------------------------------
// The program's own maintenance health at current prices: simulate the permissionless lending_account_pulse_health
// instruction (sigVerify off, nothing is signed or sent) and read the account's HealthCache back from the simulation.
const PULSE = createHash("sha256").update("global:lending_account_pulse_health").digest().subarray(0, 8);
/** Oracle accounts the program takes after each bank, per oracle setup. */
const N_ORACLE: Record<string, number> = { PythPushOracle: 1, Scope: 1, Fixed: 0, KaminoPythPush: 2, PythLST: 2, PythMSOL: 2, JuplendPythPull: 2, ScopeJuplend: 2, StakedWithPythPush: 3 };
const cmpDesc = (x: string, y: string) => {
  const a = b58decode(x), b = b58decode(y);
  for (let i = 0; i < 32; i++) if (a[i] !== b[i]) return b[i] - a[i];
  return 0;
};
async function pulse(key: string, acct: M.MAccount, banks: Map<string, M.MBank>, payer: string): Promise<{ A: number; L: number; err?: string }> {
  // accounts: marginfi_account (writable), group (the order the program checks them in, found by simulation)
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
  const r = await rpc<{ value: { err: unknown; logs: string[]; accounts: ({ data: [string, string] } | null)[] } }>(
    "simulateTransaction",
    [raw, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", accounts: { encoding: "base64", addresses: [key] } }],
    { url: URL_, minGapMs: 1500 },
  );
  if (r.value.err) {
    if (process.env.PARITY_DEBUG) console.log((r.value.logs ?? []).join("\n"));
    return { A: NaN, L: NaN, err: JSON.stringify(r.value.err).slice(0, 60) };
  }
  const d = new Uint8Array(Buffer.from(r.value.accounts[0]!.data[0], "base64"));
  const hc = M.parseHealthCache(d);
  return { A: hc.assetMaint, L: hc.liabMaint };
}

async function marginfi() {
  const bk = await gpa(M.MARGINFI_PROGRAM, [{ dataSize: M.BANK_SIZE }, { memcmp: { offset: 41, bytes: M.MARGINFI_GROUP } }]);
  const banks = new Map(bk.map((a) => [a.pubkey, M.parseBank(a.pubkey, a.data)]));
  const keys = [...new Set([...banks.values()].flatMap((b) => M.oracleAccountsFor(b)))];
  const or = await gma(keys);
  const kRate = (rb: Uint8Array) => {
    const r = K.parseReserve("", rb);
    return r.ctokenSupply ? (r.available + r.borrowed - r.fees) / r.ctokenSupply : null;
  };
  const prices = new Map([...banks.values()].map((b) => [b.address, M.bankPrice(b, (k) => or.get(k), kRate)]));
  const solBank = [...banks.values()].find((b) => b.mint === SOL_MINT && b.setup === "PythPushOracle")!;
  const ref = prices.get(solBank.address)!.price;
  const acc = await gpa(M.MARGINFI_PROGRAM, [{ dataSize: M.ACCOUNT_SIZE }, { memcmp: { offset: 8, bytes: M.MARGINFI_GROUP } }], { offset: 0, length: 1736 });
  const all = acc
    .map((a) => ({ key: a.pubkey, authority: b58encode(a.data.subarray(40, 72)), acct: M.parseAccount(a.data) }))
    .filter((x) => x.acct.balances.some((b) => b.liabShares > 0.0001))
    .map((x) => ({ ...x, r: M.marginfiExposure(x.acct, banks, prices) }))
    .filter((x) => x.r.ok)
    .map((x) => ({ ...x, e: (x.r as { ok: true; exposure: Exposure }).exposure }))
    .filter((x) => x.e.debtUsd >= 1 && (x.e.collSol > 0 || x.e.debtSol > 0))
    .map((x) => ({ ...x, l: liqOf(x.e, ref) }));
  const kamOnly = (x: { acct: M.MAccount }) => x.acct.balances.every((b) => !/^Kamino/.test(banks.get(b.bank)!.setup)); // Kamino banks need a same-slot reserve refresh
  const cands = all.filter((x) => (x.l.kind === "down" || x.l.kind === "up") && kamOnly(x)).sort((a, b) => b.e.debtUsd - a.e.debtUsd);
  const pick = [...cands.slice(0, N), ...[100, 500, 1500].map((i) => cands[i]).filter(Boolean)];
  for (const p of pick) {
    const prog = await pulse(p.key, p.acct, banks, p.authority);
    const A = p.e.collSol + p.e.collOther;
    const L = p.e.debtSol + p.e.debtOther;
    // Liquidation price implied by the program's A/L, split into SOL / non-SOL legs in our proportions.
    const sa = A ? p.e.collSol / A : 0;
    const sl = L ? p.e.debtSol / L : 0;
    const pe: Exposure = { collSol: prog.A * sa, collOther: prog.A * (1 - sa), debtSol: prog.L * sl, debtOther: prog.L * (1 - sl), debtUsd: p.e.debtUsd, collateralUsd: p.e.collateralUsd };
    const pl = Number.isFinite(prog.A) ? liqOf(pe, ref) : { kind: "none", liq: NaN };
    rows.push({
      protocol: "marginfi", id: short(p.key), side: p.l.kind, debtUsd: Math.round(p.e.debtUsd),
      setups: [...new Set(p.acct.balances.map((b) => banks.get(b.bank)!.setup))].join("+"),
      oursA: Math.round(A), progA: Math.round(prog.A), oursL: Math.round(L), progL: Math.round(prog.L),
      aDiff: pct(A, prog.A), lDiff: pct(L, prog.L),
      oursLiq: +p.l.liq.toFixed(3), progLiq: Number.isFinite(pl.liq) ? +pl.liq.toFixed(3) : null, liqDiff: Number.isFinite(pl.liq) ? pct(p.l.liq, pl.liq) : "n/a", err: prog.err ?? "",
    });
  }
  // Accounts our model calls "liquidatable now": does the program agree (sample of the largest 10)?
  const now = all.filter((x) => x.l.kind === "now" && kamOnly(x)).sort((a, b) => b.e.debtUsd - a.e.debtUsd).slice(0, 10);
  let agree = 0, disagree = 0, failed = 0;
  for (const p of now) {
    const prog = await pulse(p.key, p.acct, banks, p.authority);
    if (!Number.isFinite(prog.A)) failed++;
    else if (prog.A - prog.L <= 0) agree++;
    else disagree++;
  }
  console.log(`marginfi "liquidatable now" (our model) on the largest ${now.length} non-Kamino ones: program agrees ${agree}, says healthy ${disagree}, simulation failed ${failed}`);
}
const median = (a: number[]) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] : NaN);

// ---- Jupiter Lend ---------------------------------------------------------------------------------------------------
async function jlend() {
  const disc = (b: string) => ({ memcmp: { offset: 0, bytes: b } });
  const cf = await gpa(J.JLEND_VAULTS_PROGRAM, [disc(J.DISC.vaultConfig)]);
  const st = new Map((await gpa(J.JLEND_VAULTS_PROGRAM, [disc(J.DISC.vaultState)])).map((a) => { const s = J.parseVaultState(a.data); return [s.vaultId, s]; }));
  const md = new Map((await gpa(J.JLEND_VAULTS_PROGRAM, [disc(J.DISC.vaultMetadata)])).map((a) => { const s = J.parseVaultMetadata(a.data); return [s.vaultId, s]; }));
  const vaults = new Map<number, J.JVault>();
  for (const a of cf) {
    const c = J.parseVaultConfig(a.data);
    if (st.get(c.vaultId) && md.get(c.vaultId)) vaults.set(c.vaultId, { ...c, ...st.get(c.vaultId)!, ...md.get(c.vaultId)! });
  }
  // prices: Kamino main reserves (on-chain), as the collector does for the common mints
  const res = await gpa(K.KLEND_PROGRAM, [{ dataSize: K.RESERVE_SIZE }, { memcmp: { offset: 32, bytes: K.KAMINO_MAIN_MARKET } }]);
  const pm = new Map<string, number>();
  for (const r of res.map((a) => K.parseReserve(a.pubkey, a.data)).sort((a, b) => a.priceTs - b.priceTs)) if (r.price > 0) pm.set(r.mint, r.price);
  const ref = pm.get(SOL_MINT)!;
  const pos = await gpa(J.JLEND_VAULTS_PROGRAM, [disc(J.DISC.position)], { offset: 0, length: 71 });
  const ticks = new Map((await gpa(J.JLEND_VAULTS_PROGRAM, [disc(J.DISC.tick)], J.TICK_SLICE)).map((a) => { const t = J.parseTick(a.data); return [J.tickKey(t.vaultId, t.tick), t]; }));
  const cands = pos
    .map((a) => {
      const p = J.parsePosition(a.data);
      const v = vaults.get(p.vaultId);
      const r = v ? J.jlendExposure(p, v, ticks.get(J.tickKey(p.vaultId, p.tick)), (m) => pm.get(m)) : null;
      return { mint: b58encode(a.data.subarray(14, 46)), p, v, r };
    })
    .filter((x) => x.r?.ok)
    .map((x) => ({ ...x, e: (x.r as { ok: true; exposure: Exposure }).exposure }))
    .map((x) => ({ ...x, l: liqOf(x.e, ref) }))
    .filter((x) => x.l.kind === "down" || x.l.kind === "up")
    .sort((a, b) => b.e.debtUsd - a.e.debtUsd);
  const pick = [...cands.slice(0, N), ...[100, 500, 1500].map((i) => cands[i]).filter(Boolean)];
  const vaultsApi = new Map<number, any>(((await getJson("https://lite-api.jup.ag/lend/v1/borrow/vaults")) ?? []).map((v: any) => [Number(v.id), v]));
  for (const x of pick) {
    // owner of the position NFT: the token account of the mint holding 1 unit (Token program gPA: mint @0, amount @64)
    const tas = await rpc<{ account: { data: [string, string] } }[]>(
      "getProgramAccounts",
      ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", { encoding: "base64", dataSlice: { offset: 32, length: 32 }, filters: [{ dataSize: 165 }, { memcmp: { offset: 0, bytes: x.mint } }, { memcmp: { offset: 64, bytes: "Ahg1opVcGX" } }] }],
      { url: URL_, minGapMs: 1500 },
    ).catch(() => []);
    const owner = tas[0] ? b58encode(new Uint8Array(Buffer.from(tas[0].account.data[0], "base64"))) : undefined;
    const api = owner ? await getJson(`https://lite-api.jup.ag/lend/v1/borrow/positions?users=${owner}`) : null;
    const a = Array.isArray(api) ? api.find((y: any) => Number(y.vaultId) === x.p.vaultId && Number(y.id) === x.p.nftId) : null;
    // Liquidation collateral price in debt tokens per collateral token (independent of the current price):
    //   ours: ratio(tick) / 2^48 x vaultBorrowExchangePrice / vaultSupplyExchangePrice / LT
    //   API : (borrow + dustBorrow) / supply / LT   from Jupiter's own position amounts
    const v = x.v!;
    const rpt = (d: number) => (d < 9 ? 1e9 : 10 ** d);
    const oursP = (Number(J.ratioAtTick(x.p.tick)) / 2 ** 48) * (v.vaultBorrowExchangePrice / v.vaultSupplyExchangePrice) * (rpt(v.supplyDecimals) / rpt(v.borrowDecimals)) / v.liquidationThreshold;
    const apiP = a ? ((Number(a.borrow) + Number(a.dustBorrow)) / 10 ** v.borrowDecimals) / (Number(a.supply) / 10 ** v.supplyDecimals) / v.liquidationThreshold : NaN;
    // JL's own oracle (debt per collateral, 1e15) -> the SOL price at which JL liquidates, from the API amounts
    const vq = vaultsApi.get(x.p.vaultId);
    const oracle = vq ? Number(vq.oraclePriceLiquidate) / 1e15 : NaN;
    const down = x.l.kind === "down";
    const kApi = down ? apiP / oracle : oracle / apiP;
    const apiLiq = ref * kApi;
    rows.push({
      protocol: "jlend", id: `vault ${x.p.vaultId} · ${short(x.mint)}`, side: x.l.kind, debtUsd: Math.round(x.e.debtUsd),
      apiDebtUsd: a ? Math.round((Number(a.borrow) / 10 ** v.borrowDecimals) * (pm.get(v.borrowToken) ?? NaN)) : null,
      oursLiqColPx: +oursP.toFixed(4), apiLiqColPx: Number.isFinite(apiP) ? +apiP.toFixed(4) : null, colPxDiff: pct(oursP, apiP),
      oursLiq: +x.l.liq.toFixed(3), jlOracleLiq: Number.isFinite(apiLiq) ? +apiLiq.toFixed(3) : null, liqDiff: pct(x.l.liq, apiLiq),
      ourPriceVsJlOracle: pct((pm.get(v.supplyToken)! / pm.get(v.borrowToken)!), oracle),
    });
    await sleep(500);
  }
}
async function main() {
  if (ONLY.includes("kamino")) await kamino();
  if (ONLY.includes("marginfi")) await marginfi();
  if (ONLY.includes("jlend")) await jlend();
  console.table(rows);
  const out = arg("--json");
  if (out) fs.writeFileSync(out, JSON.stringify(rows, null, 1));
}
main().catch((e) => {
  console.error(String(e?.message ?? e).replace(/https?:\/\/[^\s"')]+/g, "[url]"));
  process.exit(1);
});

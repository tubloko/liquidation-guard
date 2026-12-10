// Records test fixtures for the lending decoders: account bytes of a few MID-ranked borrowers per protocol (the
// median, by debt, of each kind of case; never the largest) plus the protocol's own numbers read at the same moment
// (Kamino API, marginfi's simulated pulse_health, Jupiter Lend API), reduced to rounded ratios.
//
// Scrubbing (lib/lending/fixtureScrub.ts, applied before anything is written; test/lending.test.ts checks the result):
//   - borrower slices are rebuilt from the fields the decoders read; everything else (market values, timestamps,
//     emissions, owner / authority / position-mint bytes) is zero; Jupiter Lend vaultId / nftId are zeroed;
//   - every borrower balance is multiplied by one random factor drawn per recording and never stored or printed
//     (liquidation prices, LTVs and A/L do not change with it), and the expected values are computed from the scrubbed
//     bytes;
//   - protocol references are ratios only (Kamino LTV / liquidation LTV and marginfi A/L to 3 decimals, Jupiter Lend
//     debt per collateral to 4 significant digits); no absolute API value, no recording time.
// Protocol-level accounts (reserves, market, banks, oracles, vault config / state / metadata) are public state and are
// kept as read. Fixtures are named by index, not by address.
//
//   npx tsx scripts/record-lending-fixtures.ts            -> packages/core/test/fixtures/lending/{kamino,marginfi,jlend}.json
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createHash, randomInt } from "node:crypto";
import { ComputeBudgetProgram, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { rpc } from "../lib/rpc/client";
import { b58decode, b58encode } from "@kroklabs/core/tx/base58";
import { solLiquidation, type Exposure } from "@kroklabs/core/lending/exposure";
import { SOL_MINT } from "@kroklabs/core/lending/groups";
import { r3, scrubJlendPosition, scrubJlendTick, scrubKaminoObligation, scrubMarginfiAccount, sig4, type Scale } from "../lib/lending/fixtureScrub";
import * as K from "@kroklabs/core/lending/kamino";
import * as M from "@kroklabs/core/lending/marginfi";
import * as J from "@kroklabs/core/lending/jlend";

const URL_ = process.env.LENDING_RPC_URL?.trim() || "https://api.mainnet-beta.solana.com";
const OUT = path.resolve("packages/core/test/fixtures/lending");
/** One factor for the whole recording, in [0.2, 0.8): num / 10^12. Never written or printed. */
const SCALE: Scale = { num: BigInt(randomInt(200_000_000, 800_000_000)) * 1000n + BigInt(randomInt(0, 1000)), den: 10n ** 12n };
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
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
const json = async (u: string) => {
  try {
    const r = await fetch(u, { headers: { accept: "application/json" } });
    return r.ok ? ((await r.json()) as any) : null;
  } catch {
    return null;
  }
};
const liq = (e: Exposure, ref: number) => solLiquidation(e, ref);
const write = (f: string, x: unknown) => {
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, f), JSON.stringify(x, null, 1) + "\n");
  console.log("wrote", f);
};
/** The median-ranked row (by debt, rows sorted largest first) among those matching `pred`: never a top borrower. */
function mid<T extends { e: Exposure }>(rows: T[], pred: (x: T) => boolean): T | undefined {
  const c = rows.filter(pred);
  return c.length ? c[Math.floor(c.length / 2)] : undefined;
}
const liqOf = (l: ReturnType<typeof solLiquidation>) => ("liq" in l ? l.liq : null);

async function kamino() {
  const res = await gpa(K.KLEND_PROGRAM, [{ dataSize: K.RESERVE_SIZE }, { memcmp: { offset: 32, bytes: K.KAMINO_MAIN_MARKET } }]);
  const reserves = new Map(res.map((a) => [a.pubkey, K.parseReserve(a.pubkey, a.data)]));
  const raw = new Map(res.map((a) => [a.pubkey, a.data]));
  const marketBytes = (await gma([K.KAMINO_MAIN_MARKET])).get(K.KAMINO_MAIN_MARKET)!;
  const groups = K.parseElevationGroups(marketBytes);
  const sol = [...reserves.values()].filter((r) => r.mint === SOL_MINT).sort((a, b) => b.priceTs - a.priceTs)[0];
  const obl = await gpa(K.KLEND_PROGRAM, [{ dataSize: K.OBLIGATION_SIZE }, { memcmp: { offset: 32, bytes: K.KAMINO_MAIN_MARKET } }, K.HAS_DEBT_FILTER], K.OBLIGATION_SLICE);
  const rows = obl
    .map((a) => ({ key: a.pubkey, data: a.data, ob: K.parseObligation(a.data) }))
    .map((x) => ({ ...x, r: K.kaminoExposure(x.ob, reserves, groups, sol.price) }))
    .filter((x) => x.r.ok)
    .map((x) => ({ ...x, e: (x.r as { ok: true; exposure: Exposure }).exposure }))
    .filter((x) => !x.e.partlySolLeg)
    .map((x) => ({ ...x, l: liq(x.e, sol.price) }))
    .sort((a, b) => b.e.debtUsd - a.e.debtUsd);
  const pick = [
    mid(rows, (x) => x.l.kind === "down" && x.ob.elevationGroup === 0 && x.e.debtUsd > 1e3),
    mid(rows, (x) => x.l.kind === "down" && x.ob.elevationGroup !== 0 && x.e.debtUsd > 1e3),
    mid(rows, (x) => x.l.kind === "up" && x.e.debtUsd > 1e3),
    mid(rows, (x) => x.l.kind === "none" && x.e.debtUsd > 1e3),
  ].filter((x): x is (typeof rows)[number] => !!x);
  const full = await gma(pick.map((p) => p.key));
  const cases = [];
  for (const p of pick) {
    const owner = b58encode(full.get(p.key)!.subarray(64, 96));
    const api = await json(`https://api.kamino.finance/kamino-market/${K.KAMINO_MAIN_MARKET}/users/${owner}/obligations?env=mainnet-beta`);
    const st = (Array.isArray(api) ? api.find((o: any) => o.obligationAddress === p.key) : null)?.refreshedStats;
    const slice = scrubKaminoObligation(p.data, (k) => raw.get(k), SCALE);
    const r = K.kaminoExposure(K.parseObligation(slice), reserves, groups, sol.price);
    if (!r.ok) throw new Error("scrubbed obligation no longer decodes");
    const l = liq(r.exposure, sol.price);
    cases.push({
      obligation: b64(slice),
      expected: { kind: l.kind, liq: liqOf(l), debtUsd: r.exposure.debtUsd, collateralUsd: r.exposure.collateralUsd },
      kaminoApi: st ? { ltv: r3(Number(st.loanToValue)), liquidationLtv: r3(Number(st.liquidationLtv)) } : null,
    });
  }
  const used = new Set(pick.flatMap((p) => [...p.ob.deposits.map((d) => d.reserve), ...p.ob.borrows.map((b) => b.reserve)]));
  used.add(sol.address);
  write("kamino.json", {
    solReserve: sol.address,
    market: b64(marketBytes),
    reserves: Object.fromEntries([...used].map((k) => [k, b64(raw.get(k)!)])),
    cases,
  });
}

const PULSE = createHash("sha256").update("global:lending_account_pulse_health").digest().subarray(0, 8);
const N_ORACLE: Record<string, number> = { PythPushOracle: 1, Scope: 1, Fixed: 0, KaminoPythPush: 2, PythLST: 2, PythMSOL: 2, JuplendPythPull: 2, ScopeJuplend: 2, StakedWithPythPush: 3 };
const cmpDesc = (x: string, y: string) => {
  const a = b58decode(x), b = b58decode(y);
  for (let i = 0; i < 32; i++) if (a[i] !== b[i]) return b[i] - a[i];
  return 0;
};

async function marginfi() {
  const bk = await gpa(M.MARGINFI_PROGRAM, [{ dataSize: M.BANK_SIZE }, { memcmp: { offset: 41, bytes: M.MARGINFI_GROUP } }]);
  const banks = new Map(bk.map((a) => [a.pubkey, M.parseBank(a.pubkey, a.data)]));
  const rawBank = new Map(bk.map((a) => [a.pubkey, a.data]));
  const okSetups = new Set(["PythPushOracle", "Fixed", "PythLST", "PythMSOL"]); // small oracle accounts only
  const acc = await gpa(M.MARGINFI_PROGRAM, [{ dataSize: M.ACCOUNT_SIZE }, { memcmp: { offset: 8, bytes: M.MARGINFI_GROUP } }], { offset: 0, length: 1736 });
  const cands = acc
    .map((a) => ({ key: a.pubkey, data: a.data, acct: M.parseAccount(a.data) }))
    .filter((x) => x.acct.balances.some((b) => b.liabShares > 0.0001) && x.acct.balances.every((b) => banks.has(b.bank) && okSetups.has(banks.get(b.bank)!.setup)));
  const keys = [...new Set(cands.flatMap((x) => x.acct.balances.flatMap((b) => M.oracleAccountsFor(banks.get(b.bank)!))))];
  const or = await gma(keys);
  const prices = new Map([...banks.values()].filter((b) => okSetups.has(b.setup)).map((b) => [b.address, M.bankPrice(b, (k) => or.get(k), () => null)]));
  const solBank = [...banks.values()].find((b) => b.mint === SOL_MINT && b.setup === "PythPushOracle")!;
  const ref = prices.get(solBank.address)!.price;
  const rows = cands
    .map((x) => ({ ...x, r: M.marginfiExposure(x.acct, banks, prices) }))
    .filter((x) => x.r.ok)
    .map((x) => ({ ...x, e: (x.r as { ok: true; exposure: Exposure }).exposure }))
    .filter((x) => !x.e.partlySolLeg)
    .map((x) => ({ ...x, l: liq(x.e, ref), em: M.emodeMaintWeights(x.acct, banks).size > 0 }))
    .sort((a, b) => b.e.debtUsd - a.e.debtUsd);
  const pick = [
    mid(rows, (x) => x.l.kind === "down" && !x.em && x.e.debtUsd > 1e3),
    mid(rows, (x) => x.l.kind === "down" && x.acct.balances.some((b) => /LST|MSOL/.test(banks.get(b.bank)!.setup)) && x.e.debtUsd > 100),
    mid(rows, (x) => x.em && x.e.debtUsd > 100),
    mid(rows, (x) => x.l.kind === "up" && x.e.debtUsd > 100),
  ].filter((x): x is (typeof rows)[number] => !!x);
  const cases = [];
  for (const p of pick) {
    const metas = [{ pubkey: new PublicKey(p.key), isSigner: false, isWritable: true }, { pubkey: new PublicKey(M.MARGINFI_GROUP), isSigner: false, isWritable: false }];
    for (const b of p.acct.balances.map((x) => x.bank).sort(cmpDesc)) {
      metas.push({ pubkey: new PublicKey(b), isSigner: false, isWritable: false });
      for (const o of banks.get(b)!.oracleKeys.slice(0, N_ORACLE[banks.get(b)!.setup] ?? 0)) metas.push({ pubkey: new PublicKey(o), isSigner: false, isWritable: false });
    }
    const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), new TransactionInstruction({ programId: new PublicKey(M.MARGINFI_PROGRAM), keys: metas, data: Buffer.from(PULSE) }));
    tx.feePayer = new PublicKey(b58encode(p.data.subarray(40, 72)));
    tx.recentBlockhash = "11111111111111111111111111111111";
    const sim = await rpc<any>("simulateTransaction", [tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64"), { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", accounts: { encoding: "base64", addresses: [p.key] } }], { url: URL_, minGapMs: 1500 }).catch(() => null);
    const hc = sim && !sim.value.err ? M.parseHealthCache(new Uint8Array(Buffer.from(sim.value.accounts[0].data[0], "base64"))) : null;
    const slice = scrubMarginfiAccount(p.data.subarray(M.ACCOUNT_SLICE.offset, M.ACCOUNT_SLICE.offset + M.ACCOUNT_SLICE.length), SCALE);
    const r = M.marginfiExposure(M.parseAccount(slice), banks, prices);
    if (!r.ok) throw new Error("scrubbed account no longer decodes");
    const l = liq(r.exposure, ref);
    cases.push({
      account: b64(slice),
      emode: p.em,
      expected: { kind: l.kind, liq: liqOf(l), A: r.exposure.collSol + r.exposure.collOther, L: r.exposure.debtSol + r.exposure.debtOther, debtUsd: r.exposure.debtUsd },
      program: hc && hc.liabMaint > 0 ? { assetToLiab: r3(hc.assetMaint / hc.liabMaint) } : null,
    });
  }
  const usedBanks = new Set(pick.flatMap((p) => p.acct.balances.map((b) => b.bank)));
  usedBanks.add(solBank.address);
  const usedOracles = new Set([...usedBanks].flatMap((b) => M.oracleAccountsFor(banks.get(b)!)));
  write("marginfi.json", {
    solBank: solBank.address,
    banks: Object.fromEntries([...usedBanks].map((k) => [k, b64(rawBank.get(k)!)])),
    oracles: Object.fromEntries([...usedOracles].map((k) => [k, b64(or.get(k)!)])),
    cases,
  });
}

async function jlend() {
  const disc = (b: string) => ({ memcmp: { offset: 0, bytes: b } });
  const cf = await gpa(J.JLEND_VAULTS_PROGRAM, [disc(J.DISC.vaultConfig)]);
  const st = await gpa(J.JLEND_VAULTS_PROGRAM, [disc(J.DISC.vaultState)]);
  const md = await gpa(J.JLEND_VAULTS_PROGRAM, [disc(J.DISC.vaultMetadata)]);
  const byId = <T extends { vaultId: number }>(xs: { data: Uint8Array }[], f: (b: Uint8Array) => T) => new Map(xs.map((a) => { const v = f(a.data); return [v.vaultId, { v, raw: a.data }] as const; }));
  const C = byId(cf, J.parseVaultConfig), S = byId(st, J.parseVaultState), D = byId(md, J.parseVaultMetadata);
  const vault = (id: number): J.JVault => ({ ...C.get(id)!.v, ...S.get(id)!.v, ...D.get(id)!.v });
  const res = await gpa(K.KLEND_PROGRAM, [{ dataSize: K.RESERVE_SIZE }, { memcmp: { offset: 32, bytes: K.KAMINO_MAIN_MARKET } }]);
  const pm = new Map<string, number>();
  for (const r of res.map((a) => K.parseReserve(a.pubkey, a.data)).sort((a, b) => a.priceTs - b.priceTs)) if (r.price > 0) pm.set(r.mint, r.price);
  const pos = await gpa(J.JLEND_VAULTS_PROGRAM, [disc(J.DISC.position)], { offset: 0, length: 71 });
  const ticks = new Map((await gpa(J.JLEND_VAULTS_PROGRAM, [disc(J.DISC.tick)], J.TICK_SLICE)).map((a) => { const t = J.parseTick(a.data); return [J.tickKey(t.vaultId, t.tick), { t, raw: a.data }]; }));
  const rows = pos
    .map((a) => ({ data: a.data, mint: b58encode(a.data.subarray(14, 46)), p: J.parsePosition(a.data) }))
    .filter((x) => C.has(x.p.vaultId) && S.has(x.p.vaultId) && D.has(x.p.vaultId))
    .map((x) => ({ ...x, r: J.jlendExposure(x.p, vault(x.p.vaultId), ticks.get(J.tickKey(x.p.vaultId, x.p.tick))?.t, (m) => pm.get(m)) }))
    .filter((x) => x.r.ok)
    .map((x) => ({ ...x, e: (x.r as { ok: true; exposure: Exposure }).exposure }))
    .map((x) => ({ ...x, l: liq(x.e, pm.get(SOL_MINT)!) }))
    .sort((a, b) => b.e.debtUsd - a.e.debtUsd);
  const supply = (x: (typeof rows)[number]) => C.get(x.p.vaultId)!.v.supplyToken;
  const pick = [
    mid(rows, (x) => !x.e.partlySolLeg && x.l.kind === "down" && supply(x) === SOL_MINT && x.e.debtUsd > 100),
    mid(rows, (x) => !x.e.partlySolLeg && x.l.kind === "down" && supply(x) !== SOL_MINT && x.e.debtUsd > 100),
    mid(rows, (x) => !x.e.partlySolLeg && x.l.kind === "up" && x.e.debtUsd > 100),
    mid(rows, (x) => !!x.e.partlySolLeg && x.e.debtUsd > 100), // a JLP leg: flagged, not drawn
  ].filter((x): x is (typeof rows)[number] => !!x);
  const cases = [];
  for (const x of pick) {
    const v = vault(x.p.vaultId);
    const tas = await rpc<{ account: { data: [string, string] } }[]>("getProgramAccounts", ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", { encoding: "base64", dataSlice: { offset: 32, length: 32 }, filters: [{ dataSize: 165 }, { memcmp: { offset: 0, bytes: x.mint } }, { memcmp: { offset: 64, bytes: "Ahg1opVcGX" } }] }], { url: URL_, minGapMs: 1500 }).catch(() => []);
    const owner = tas[0] ? b58encode(new Uint8Array(Buffer.from(tas[0].account.data[0], "base64"))) : null;
    const api = owner ? await json(`https://lite-api.jup.ag/lend/v1/borrow/positions?users=${owner}`) : null;
    const a = Array.isArray(api) ? api.find((y: any) => Number(y.vaultId) === x.p.vaultId && Number(y.id) === x.p.nftId) : null;
    const position = scrubJlendPosition(x.data.subarray(J.POSITION_SLICE.offset, J.POSITION_SLICE.offset + J.POSITION_SLICE.length), SCALE);
    const tk = ticks.get(J.tickKey(x.p.vaultId, x.p.tick));
    const tick = tk ? scrubJlendTick(tk.raw) : null;
    const prices = { [v.supplyToken]: pm.get(v.supplyToken), [v.borrowToken]: pm.get(v.borrowToken), [SOL_MINT]: pm.get(SOL_MINT) };
    const r = J.jlendExposure(J.parsePosition(position), v, tick ? J.parseTick(tick) : undefined, (m) => prices[m]);
    if (!r.ok) throw new Error("scrubbed position no longer decodes");
    const l = liq(r.exposure, pm.get(SOL_MINT)!);
    // Jupiter's own amounts as debt-token per collateral-token ratios (scale-free): borrow / supply, (borrow + dust) / supply.
    const tok = (n: number, d: number) => n / 10 ** d;
    cases.push({
      position: b64(position),
      tick: tick ? b64(tick) : null,
      vault: { config: b64(C.get(x.p.vaultId)!.raw), state: b64(S.get(x.p.vaultId)!.raw), metadata: b64(D.get(x.p.vaultId)!.raw) },
      prices,
      expected: { kind: r.exposure.partlySolLeg ? "partly-sol" : l.kind, liq: r.exposure.partlySolLeg ? null : liqOf(l), debtUsd: r.exposure.debtUsd, collateralUsd: r.exposure.collateralUsd },
      jupiterApi: a && Number(a.supply) > 0
        ? {
            borrowPerSupply: sig4(tok(Number(a.borrow), v.borrowDecimals) / tok(Number(a.supply), v.supplyDecimals)),
            tickDebtPerSupply: sig4(tok(Number(a.borrow) + Number(a.dustBorrow), v.borrowDecimals) / tok(Number(a.supply), v.supplyDecimals)),
          }
        : null,
    });
  }
  write("jlend.json", { cases });
}

async function main() {
  await kamino();
  await marginfi();
  await jlend();
}
main().catch((e) => {
  console.error(String(e?.message ?? e).replace(/https?:\/\/[^\s"')]+/g, "[url]"));
  process.exit(1);
});

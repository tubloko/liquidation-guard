// Read-only check of the marginfi repay / add-collateral transactions against real mainnet accounts of the main group
// (docs/marginfi-actions.md).
//
//   npx tsx scripts/marginfi-actions-sim.ts [--n 16] [--pages 6] [--from <bank address>]
//
// 1. Collects marginfi accounts from recent lending_account_repay / _deposit / _borrow transactions of the main group
//    (signatures of the marginfi program, or of one bank with --from, e.g. the SOL bank for SOL debts).
// 2. Reads each like the app (packages/core/src/marginfi/read.ts) and the authority's balances; picks a repay and / or a deposit the
//    authority can fund from its wallet (30 % of a debt, all of it when the wallet covers it, 20 % of a wallet balance).
// 3. Builds the app's transaction (packages/core/src/marginfi/build.ts), runs the guard, simulates it with the authority as fee payer
//    (sigVerify false, replaceRecentBlockhash true) and reads the account as the simulation leaves it: the trailing
//    pulse_health makes marginfi's program compute the new health itself. Compares that buffer with ours. "Before" is a
//    pulse-only simulation.
// Nothing is signed or sent. Accounts are printed only as a short hash. RPC: SOLANA_RPC_URL (never printed).
import { createHash } from "node:crypto";
import { rpc } from "../lib/rpc/client";
import { b64ToBytes } from "@kroklabs/core/jupiter/bytes";
import { b58decode } from "@kroklabs/core/tx/base58";
import { bytesToB64 } from "@kroklabs/core/tx/wire";
import { WSOL_MINT } from "@kroklabs/core/tx/constants";
import { metrics } from "@kroklabs/core/kamino/math";
import { healthAccounts, healthCache, isLiability, parseAccountRefs } from "@kroklabs/core/marginfi/accounts";
import * as Mx from "@kroklabs/core/lending/marginfi";
import { Le } from "@kroklabs/core/lending/bytes";
import { ataFor, buildMarginfiActionTx, pulseIx } from "@kroklabs/core/marginfi/build";
import { BANK_PREMIUM_ACTIVE, MARGINFI_MAIN_GROUP, MARGINFI_PROGRAM_ID, MDISC, STANDARD_ASSET_TAGS } from "@kroklabs/core/marginfi/constants";
import { assertMarginfiIntent } from "@kroklabs/core/marginfi/guard";
import { debtBaseUnits, predictAfter, readAccount, sharesAfter, stateOf, type FreshAccount, type Gmo } from "@kroklabs/core/marginfi/read";
import { ComputeBudgetProgram, PublicKey, TransactionMessage, VersionedTransaction } from "@solana/web3.js";

const URL = process.env.SOLANA_RPC_URL?.trim() || "https://api.mainnet-beta.solana.com";
const o = { url: URL, minGapMs: 120, retries: 4 };
const arg = (k: string, d: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const N = Number(arg("n", "16"));
const PAGES = Number(arg("pages", "6"));
const FROM = arg("from", MARGINFI_PROGRAM_ID);
const tag = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 6);
const gmo: Gmo = async (keys) => {
  const out: ({ data: Uint8Array; owner: string } | null)[] = [];
  for (let i = 0; i < keys.length; i += 100) {
    const r = await rpc<{ value: ({ data: [string, string]; owner: string } | null)[] }>("getMultipleAccounts", [keys.slice(i, i + 100), { encoding: "base64", commitment: "confirmed" }], o);
    for (const v of r.value) out.push(v ? { data: b64ToBytes(v.data[0]), owner: v.owner } : null);
  }
  return out;
};
const eq8 = (a: Uint8Array, b: Uint8Array) => a.length >= 8 && b.every((x, i) => a[i] === x);
const BORROW = createHash("sha256").update("global:lending_account_borrow").digest().subarray(0, 8);

async function accountsFromTxs(): Promise<string[]> {
  const out = new Set<string>();
  let before: string | undefined;
  for (let p = 0; p < PAGES && out.size < N * 3; p++) {
    const sigs = await rpc<{ signature: string; err: unknown }[]>("getSignaturesForAddress", [FROM, { limit: 100, before }], o);
    before = sigs.at(-1)?.signature;
    for (const s of sigs) {
      if (s.err) continue;
      const tx = await rpc<any>("getTransaction", [s.signature, { encoding: "json", maxSupportedTransactionVersion: 0, commitment: "confirmed" }], o).catch(() => null);
      if (!tx) continue;
      const m = tx.transaction.message;
      const keys: string[] = [...m.accountKeys, ...(tx.meta?.loadedAddresses?.writable ?? []), ...(tx.meta?.loadedAddresses?.readonly ?? [])];
      for (const ix of m.instructions) {
        if (keys[ix.programIdIndex] !== MARGINFI_PROGRAM_ID) continue;
        const d = b58decode(ix.data);
        if (!(eq8(d, MDISC.repay) || eq8(d, MDISC.deposit) || eq8(d, BORROW))) continue;
        if (keys[ix.accounts[0]] !== MARGINFI_MAIN_GROUP) continue;
        out.add(keys[ix.accounts[1]]);
      }
    }
  }
  return [...out];
}

async function tokenBalance(mint: string, owner: string, program: string): Promise<bigint> {
  if (mint === WSOL_MINT) {
    const r = await rpc<{ value: number }>("getBalance", [owner, { commitment: "confirmed" }], o);
    return BigInt(r.value) - 10_000_000n;
  }
  try {
    const r = await rpc<{ value: { amount: string } }>("getTokenAccountBalance", [ataFor(mint, owner, program), { commitment: "confirmed" }], o);
    return BigInt(r.value.amount);
  } catch {
    return 0n;
  }
}

async function simulate(tx: VersionedTransaction, account: string) {
  const r = await rpc<{ value: { err: unknown; logs: string[] | null; unitsConsumed?: number; accounts?: ({ data: [string, string] } | null)[] } }>(
    "simulateTransaction",
    [bytesToB64(tx.serialize()), { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", accounts: { encoding: "base64", addresses: [account] } }],
    o,
  );
  const acc = r.value.accounts?.[0];
  const raw = acc ? b64ToBytes(acc.data[0]) : null;
  return { err: r.value.err, logs: r.value.logs ?? [], cu: r.value.unitsConsumed ?? 0, raw, hc: raw ? healthCache(raw) : null };
}

/** The program's health now: pulse_health only. */
async function programBefore(f: FreshAccount, blockhash: string) {
  const read = (k: string) => f.oracleBytes.get(k);
  const banks = f.account.balances.map((b) => f.banks.get(b.bank)!);
  const ixs = [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }), pulseIx(f.account, healthAccounts(banks, read))];
  const msg = new TransactionMessage({ payerKey: new PublicKey(f.account.authority), recentBlockhash: blockhash, instructions: ixs }).compileToV0Message();
  return simulate(new VersionedTransaction(msg), f.account.address);
}

/** Pyth / Scope price age per bank vs the bank's oracle_max_age (BankConfig @800). */
function ages(f: FreshAccount): string {
  const now = Math.floor(Date.now() / 1000);
  return f.account.balances
    .map((b) => {
      const B = f.mbanks.get(b.bank)!;
      const raw = B.oracleKeys[0] ? f.oracleBytes.get(B.oracleKeys[0]) : null;
      const ts = raw ? (/Pyth/.test(B.setup) ? Mx.parsePythPush(raw)?.publishTime : B.setup.startsWith("Scope") ? Mx.parseScopeEntry(raw, B.scopeIndex)?.ts : undefined) : undefined;
      return `${B.setup} ${ts ? now - ts : "?"}s/${maxAge.get(b.bank) ?? "?"}s`;
    })
    .join(", ");
}
const maxAge = new Map<string, number>();

const pct = (x: number | null | undefined) => (x === null || x === undefined ? "—" : `${(x * 100).toFixed(3)}%`);
const bp = (a: number | null, b: number | null) => (a === null || b === null ? "—" : `${((a - b) * 1e4).toFixed(1)} bp`);
const fmt = (v: bigint, d: number) => (Number(v) / 10 ** d).toPrecision(5);

async function main() {
  const accts = await accountsFromTxs();
  console.error(`candidates: ${accts.length}`);
  const rows: string[] = [];
  let premiumBanks = 0, premiumOutstanding = 0;
  let done = 0;
  for (const addr of accts) {
    if (done >= N) break;
    let f: FreshAccount;
    try {
      f = await readAccount(addr, gmo);
    } catch (e) {
      console.error(`${tag(addr)} skip: ${(e as Error).message}`);
      continue;
    }
    if (!f.state.debt.length) continue;
    done++;
    for (const b of f.banks.keys()) {
      const raw = (await gmo([b]))[0];
      if (raw) maxAge.set(b, new Le(raw.data).u16(800));
    }
    for (const b of f.banks.values()) if ((b.flags & BANK_PREMIUM_ACTIVE) !== 0n) premiumBanks++;
    for (const b of f.account.balances) if (b.premiumOutstanding > 0) premiumOutstanding++;
    const owner = f.account.authority;
    const bh = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }], o);
    const before = metrics(f.state);
    const pb = await programBefore(f, bh.value.blockhash).catch(() => ({ hc: null }));
    const progBefore = pb.hc?.buffer ?? null;
    if (pb.hc && !(pb.hc.engineOk && pb.hc.oracleOk)) console.error(`${tag(addr)} pulse before: internal err ${pb.hc.internalErr}, mrgn err ${pb.hc.mrgnErr}; price ages ${ages(f)}`);
    const read = (k: string) => f.oracleBytes.get(k);
    const tries: { kind: "repay" | "deposit"; bank: string }[] = [
      ...f.state.debt.map((l) => ({ kind: "repay" as const, bank: l.reserve })),
      ...f.state.collateral.map((l) => ({ kind: "deposit" as const, bank: l.reserve })),
    ];
    for (const t of tries) {
      const bank = f.banks.get(t.bank)!;
      const mint = f.mints.get(bank.mint)!;
      const leg = (t.kind === "repay" ? f.state.debt : f.state.collateral).find((l) => l.reserve === t.bank)!;
      const label = `${tag(addr)} ${t.kind} ${leg.symbol}${mint.tokenProgram !== "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" ? " (T22)" : ""}`;
      if (!STANDARD_ASSET_TAGS.has(bank.assetTag)) {
        rows.push(`| ${label} | — | skipped: asset tag ${bank.assetTag} (integration bank) |`);
        continue;
      }
      const have = await tokenBalance(bank.mint, owner, mint.tokenProgram);
      if (have <= 0n) continue;
      let amount: bigint, repayAll = false, wrap: bigint | undefined, tokens: number | "all";
      if (t.kind === "repay") {
        const debt = debtBaseUnits(f, t.bank);
        const need = debt + debt / 1000n + 1n;
        if (have >= need) (amount = need, (repayAll = true), (tokens = "all"));
        else {
          amount = (debt * 3n) / 10n;
          if (amount > have) amount = have;
          tokens = Number(amount) / 10 ** bank.decimals;
        }
      } else {
        amount = have / 5n;
        tokens = Number(amount) / 10 ** bank.decimals;
      }
      if (amount <= 0n) continue;
      if (bank.mint === WSOL_MINT) wrap = amount;
      const predicted = predictAfter(f, t.kind, t.bank, tokens);
      let built;
      const intent = { wallet: owner, kind: t.kind, account: f.account, bank, tokenProgram: mint.tokenProgram, amount, repayAll, wrapLamports: wrap };
      try {
        built = buildMarginfiActionTx({ ...intent, owner, recentBlockhash: bh.value.blockhash });
        assertMarginfiIntent(built.tx.serialize(), intent);
      } catch (e) {
        rows.push(`| ${label} | — | BUILD/GUARD FAIL ${(e as Error).message} |`);
        continue;
      }
      // 1. The transaction the app would ask to sign, simulated: the account as the program leaves it.
      const sim = await simulate(built.tx, addr);
      const size = built.tx.serialize().length;
      const cleared = predicted.weightedDebt === 0;
      // Our rule on the program's resulting balances (shares written by the program itself).
      let fromSim: number | null = null, simCleared = false, closed = "";
      if (!sim.err && sim.raw) {
        const post = parseAccountRefs(addr, sim.raw);
        const pb2 = post.balances.find((b) => b.bank === t.bank);
        closed = t.kind === "repay" && repayAll ? (pb2 ? (isLiability(pb2) ? " balance NOT closed" : " balance zeroed") : " balance closed") : "";
        const m2 = metrics(stateOf(post.balances, f, f.state.solPrice));
        fromSim = m2.buffer;
        simCleared = m2.weightedDebt === 0;
      }
      // 2. The same transaction plus a trailing pulse_health (simulation only, never part of what the app signs): the
      //    program's own maintenance health after the action, when every oracle is within the bank's max age.
      const after = sharesAfter(f.account.balances, f, t.kind, t.bank, tokens);
      const afterBanks = after.map((b) => f.banks.get(b.bank)!);
      const msg = TransactionMessage.decompile(built.tx.message);
      const at = msg.instructions.findIndex((ix) => ix.programId.toBase58() === MARGINFI_PROGRAM_ID);
      msg.instructions.splice(at + 1, 0, pulseIx(f.account, healthAccounts(afterBanks, read)));
      msg.instructions[0] = ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 });
      // (with many balances the pulse variant can exceed 1,232 B: then there is no program value for that row)
      const sim2 = sim.err ? null : await simulate(new VersionedTransaction(msg.compileToV0Message()), addr).catch(() => null);
      const prog = sim2?.hc?.buffer ?? null;
      const progNote = sim2?.hc && !(sim2.hc.engineOk && sim2.hc.oracleOk) ? `n/a (${sim2.hc.internalErr || sim2.hc.mrgnErr})` : null;
      const status = sim.err ? `FAIL ${JSON.stringify(sim.err).slice(0, 80)} ${sim.logs.filter((l) => /Error|failed/i.test(l)).slice(-2).join(" / ").slice(0, 200)}` : `OK ${sim.cu} / ${built.cuLimit} CU, ${size} B${closed}`;
      rows.push(
        `| ${label} | ${repayAll ? "ALL " : ""}${fmt(amount, bank.decimals)} | ${pct(before.buffer)} / ${pct(progBefore)} | ${cleared ? "debt cleared" : pct(predicted.buffer)} | ${simCleared ? "debt cleared" : pct(fromSim)} | ${cleared || simCleared ? "—" : bp(predicted.buffer, fromSim)} | ${progNote ?? (simCleared ? "no debt" : pct(prog))} | ${cleared || progNote ? "—" : bp(predicted.buffer, prog)} | ${status} |`,
      );
      console.error(rows.at(-1));
    }
  }
  console.log("| account / action | amount | buffer before: ours / program | predicted after | from simulated balances | ours − sim | program pulse after | ours − program | simulation |");
  console.log("|---|---|---|---|---|---|---|---|---|");
  for (const r of rows) console.log(r);
  console.log(`\npremium-active banks seen (with repeats): ${premiumBanks}; balances with premium outstanding: ${premiumOutstanding}`);
}
main();

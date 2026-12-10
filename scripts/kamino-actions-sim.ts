// Read-only check of the Kamino repay / add-collateral transactions against real mainnet obligations (docs/kamino-actions.md).
//
//   npx tsx scripts/kamino-actions-sim.ts [--n 12] [--market main|any]
//
// 1. Collects obligations from recent klend transactions on a few main-market reserves (refresh_obligation accounts).
// 2. For each, reads it like the app (packages/core/src/kamino/read.ts) and the owner's balances; picks a repay and / or a deposit
//    the owner can actually fund from the wallet (a part of the debt, or all of it when the wallet covers it).
// 3. Builds the app's transaction (packages/core/src/kamino/build.ts), runs the guard, simulates it with the obligation owner as fee
//    payer (sigVerify false, replaceRecentBlockhash true) and reads the obligation as the simulation leaves it: the
//    trailing refresh makes Kamino's program compute the new values itself. Compares that buffer with ours.
// Nothing is signed or sent. Obligations and owners are printed only as a short hash. RPC: SOLANA_RPC_URL (never printed).
import { createHash } from "node:crypto";
import { rpc } from "../lib/rpc/client";
import { b64ToBytes } from "@kroklabs/core/jupiter/bytes";
import { b58decode } from "@kroklabs/core/tx/base58";
import { bytesToB64 } from "@kroklabs/core/tx/wire";
import { WSOL_MINT } from "@kroklabs/core/tx/constants";
import { KAMINO_MAIN_MARKET } from "@kroklabs/core/lending/kamino";
import { obligationValues } from "@kroklabs/core/kamino/accounts";
import { buildKaminoActionTx, ataFor, actionFarm, obligationFarmState } from "@kroklabs/core/kamino/build";
import { KLEND_PROGRAM_ID, KDISC, U64_MAX } from "@kroklabs/core/kamino/constants";
import { afterDeposit, afterRepay, metrics } from "@kroklabs/core/kamino/math";
import { readObligation, debtBaseUnits, type FreshObligation } from "@kroklabs/core/kamino/read";
import { assertKaminoIntent } from "@kroklabs/core/kamino/guard";
import { ComputeBudgetProgram, TransactionMessage, VersionedTransaction, PublicKey } from "@solana/web3.js";
import { refreshObligationIx, refreshReserveIx, refreshOrder } from "@kroklabs/core/kamino/build";

const URL = process.env.SOLANA_RPC_URL?.trim() || "https://api.mainnet-beta.solana.com";
const o = { url: URL, minGapMs: 120, retries: 4 };
const arg = (k: string, d: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const N = Number(arg("n", "12"));
const ANY_MARKET = arg("market", "main") === "any";
const tag = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 6);
const gma = async (keys: string[]) => {
  const out: (Uint8Array | null)[] = [];
  for (let i = 0; i < keys.length; i += 100) {
    const r = await rpc<{ value: ({ data: [string, string] } | null)[] }>("getMultipleAccounts", [keys.slice(i, i + 100), { encoding: "base64", commitment: "confirmed" }], o);
    for (const v of r.value) out.push(v ? b64ToBytes(v.data[0]) : null);
  }
  return out;
};
const eq8 = (a: Uint8Array, b: Uint8Array) => a.length >= 8 && b.every((x, i) => a[i] === x);

/** Obligations seen in recent refresh_obligation instructions touching `reserve`. */
async function obligationsFrom(reserve: string, limit: number): Promise<string[]> {
  const sigs = await rpc<{ signature: string; err: unknown }[]>("getSignaturesForAddress", [reserve, { limit }], o);
  const out = new Set<string>();
  for (const s of sigs) {
    if (s.err) continue;
    const tx = await rpc<any>("getTransaction", [s.signature, { encoding: "json", maxSupportedTransactionVersion: 1, commitment: "confirmed" }], o).catch(() => null);
    if (!tx) continue;
    const m = tx.transaction.message;
    const keys: string[] = [...m.accountKeys, ...(tx.meta?.loadedAddresses?.writable ?? []), ...(tx.meta?.loadedAddresses?.readonly ?? [])];
    for (const ix of m.instructions) {
      if (keys[ix.programIdIndex] !== KLEND_PROGRAM_ID) continue;
      if (!eq8(b58decode(ix.data), KDISC.refreshObligation)) continue;
      if (!ANY_MARKET && keys[ix.accounts[0]] !== KAMINO_MAIN_MARKET) continue;
      out.add(keys[ix.accounts[1]]);
    }
    if (out.size >= 40) break;
  }
  return [...out];
}

async function tokenBalance(mint: string, owner: string, program: string): Promise<bigint> {
  if (mint === WSOL_MINT) {
    const r = await rpc<{ value: number }>("getBalance", [owner, { commitment: "confirmed" }], o);
    return BigInt(r.value);
  }
  try {
    const r = await rpc<{ value: { amount: string } }>("getTokenAccountBalance", [ataFor(mint, owner, program), { commitment: "confirmed" }], o);
    return BigInt(r.value.amount);
  } catch {
    return 0n;
  }
}

async function simulate(tx: VersionedTransaction, obligation: string) {
  const r = await rpc<{ value: { err: unknown; logs: string[] | null; unitsConsumed?: number; accounts?: ({ data: [string, string] } | null)[] } }>(
    "simulateTransaction",
    [bytesToB64(tx.serialize()), { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", accounts: { encoding: "base64", addresses: [obligation] } }],
    o,
  );
  const acc = r.value.accounts?.[0];
  return { err: r.value.err, logs: r.value.logs ?? [], units: r.value.unitsConsumed ?? null, post: acc ? b64ToBytes(acc.data[0]) : null };
}

/** Kamino's own buffer right now: a refresh-only transaction (validation only; the app never builds it). */
async function kaminoNow(f: FreshObligation, blockhash: string) {
  const order = refreshOrder(f.obligation, [...f.reserves.keys()][0]).filter((k) => f.reserves.has(k));
  const ixs = [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }), ...order.map((k) => refreshReserveIx(f.reserves.get(k)!)), refreshObligationIx(f.obligation)];
  const msg = new TransactionMessage({ payerKey: new PublicKey(f.obligation.owner), recentBlockhash: blockhash, instructions: ixs }).compileToV0Message();
  const s = await simulate(new VersionedTransaction(msg), f.obligation.address);
  return s.err === null && s.post ? obligationValues(s.post).buffer : null;
}

const pct = (x: number | null | undefined) => (x === null || x === undefined ? "—" : `${(x * 100).toFixed(3)}%`);

async function main() {
  const sources = ["d4A2prbA2whesmvHaL88BH6Ewn5N4bTSU2Ze8P6Bc4Q", "D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59", "H3t6qZ1JkguCNTi9uzVKqQ7dvt2cum4XiXWom6Gn5e5S", "2gc9Dm1eB6UgVYFBUN9bWks6Kes9PbWSaPaa9DqyvEiN"];
  const extra = arg("reserves", "").split(",").filter(Boolean);
  const cands = new Set<string>();
  const borrowOf = arg("borrow-reserve", "");
  const marketAddr = arg("market-addr", "");
  if (marketAddr) {
    // Obligations with debt in another klend market (keys only), a deterministic sample.
    const all = await rpc<{ pubkey: string }[]>("getProgramAccounts", [KLEND_PROGRAM_ID, { encoding: "base64", dataSlice: { offset: 0, length: 0 }, filters: [{ dataSize: 3344 }, { memcmp: { offset: 32, bytes: marketAddr } }, { memcmp: { offset: 2287, bytes: "2" } }] }], { ...o, retries: 2 });
    console.error(`obligations with debt in that market: ${all.length}`);
    for (const k of all.map((x) => x.pubkey).sort((a, b) => tag(a).localeCompare(tag(b))).slice(0, Number(arg("sample", "60")))) cands.add(k);
  } else if (borrowOf) {
    // Obligations whose first borrow is in `borrowOf` (keys only), a deterministic sample of them.
    const all = await rpc<{ pubkey: string }[]>("getProgramAccounts", [KLEND_PROGRAM_ID, { encoding: "base64", dataSlice: { offset: 0, length: 0 }, filters: [{ dataSize: 3344 }, { memcmp: { offset: 32, bytes: KAMINO_MAIN_MARKET } }, { memcmp: { offset: 1208, bytes: borrowOf } }] }], { ...o, retries: 2 });
    const sorted = all.map((x) => x.pubkey).sort((a, b) => tag(a).localeCompare(tag(b)));
    console.error(`obligations with that first borrow: ${all.length}`);
    for (const k of sorted.slice(0, Number(arg("sample", "60")))) cands.add(k);
  } else for (const r of [...sources, ...extra]) for (const a of await obligationsFrom(r, Number(arg("sigs", "120")))) cands.add(a);
  console.error(`candidates: ${cands.size}`);
  const rows: string[] = [];
  let done = 0;
  for (const addr of cands) {
    if (done >= N) break;
    let f: FreshObligation;
    try {
      f = await readObligation(addr, gma);
    } catch (e) {
      console.error(`${tag(addr)} skip: ${(e as Error).message}`);
      continue;
    }
    if (!f.state.debt.length) continue;
    const owner = f.obligation.owner;
    const bh = (await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }], o)).value.blockhash;
    const now = await kaminoNow(f, bh).catch(() => null);
    const before = metrics(f.state);
    const tried: string[] = [];
    for (const kind of ["repay", "deposit"] as const) {
      const legs = kind === "repay" ? f.state.debt : f.state.collateral;
      for (const leg of legs) {
        const r = f.reserves.get(leg.reserve)!;
        const bal = await tokenBalance(leg.mint, owner, r.tokenProgram);
        const isSol = leg.mint === WSOL_MINT;
        const spendable = isSol ? bal - 20_000_000n : bal;
        if (spendable <= 0n) continue;
        const legBase = BigInt(Math.floor(leg.amount * 10 ** leg.decimals));
        let amount: bigint;
        let wrap: bigint | undefined;
        let label: string;
        if (kind === "repay" && spendable > (debtBaseUnits(f, leg.reserve) * 1001n) / 1000n + 10n) {
          amount = U64_MAX;
          wrap = isSol ? (debtBaseUnits(f, leg.reserve) * 1001n) / 1000n + 10n : undefined;
          label = "repay ALL";
        } else {
          const cap = kind === "repay" ? (legBase * 3n) / 10n : (legBase * 2n) / 10n;
          amount = spendable < cap ? spendable : cap;
          if (amount <= 0n) continue;
          wrap = isSol ? amount : undefined;
          label = kind;
        }
        const tokens = amount === U64_MAX ? leg.amount : Number(amount) / 10 ** leg.decimals;
        const pred = metrics(kind === "repay" ? afterRepay(f.state, leg.reserve, tokens) : afterDeposit(f.state, leg.reserve, tokens));
        const farm = actionFarm(kind, r);
        const farmNote = farm ? (f.farmStates.get(obligationFarmState(farm, addr)) ? "farm" : "farm-uninit") : "";
        let res = "";
        let sim: Awaited<ReturnType<typeof simulate>> | null = null;
        let postRefresh = false;
        try {
          const b = buildKaminoActionTx({ kind, owner, obligation: f.obligation, reserves: f.reserves, reserve: r, amount, wrapLamports: wrap, recentBlockhash: bh });
          postRefresh = b.postRefresh;
          assertKaminoIntent(b.tx.serialize(), { wallet: owner, kind, obligation: f.obligation, reserves: f.reserves, reserve: leg.reserve, amount, wrapLamports: wrap });
          sim = await simulate(b.tx, addr);
          const k = sim.err === null && sim.post && postRefresh ? obligationValues(sim.post).buffer : null;
          res = sim.err === null ? `OK ${sim.units} / ${b.cuLimit} CU, ${b.tx.serialize().length} B` : `FAIL ${JSON.stringify(sim.err)} ${sim.logs.filter((l) => /Error|error/.test(l)).slice(-2).join(" | ")}`;
          const diff = k !== null && pred.buffer !== null ? ((pred.buffer - k) * 10000).toFixed(1) + " bp" : "—";
          rows.push(
            `| ${tag(addr)} | ${f.obligation.elevationGroup || "-"} | ${label} | ${tokens.toPrecision(5)} ${leg.symbol}${farmNote ? ` (${farmNote})` : ""} | ${pct(before.buffer)} / ${pct(now)} | ${pct(pred.buffer)} | ${pct(k)} | ${diff} | ${res} |`,
          );
        } catch (e) {
          rows.push(`| ${tag(addr)} | ${f.obligation.elevationGroup || "-"} | ${label} | ${tokens.toPrecision(5)} ${leg.symbol} | ${pct(before.buffer)} | ${pct(pred.buffer)} | — | — | BUILD/GUARD: ${(e as Error).message.slice(0, 120)} |`);
        }
        tried.push(kind);
        if (sim && sim.err !== null && process.env.LOGS) console.error(sim.logs.slice(-25).join("\n"));
        break; // one leg per kind
      }
    }
    if (tried.length) done++;
    else console.error(`${tag(addr)}: owner holds none of the tokens (skipped)`);
  }
  console.log("| obligation | e-group | action | amount | buffer before: ours / Kamino | predicted after | Kamino after (simulated) | ours − Kamino | simulation |");
  console.log("|---|---|---|---|---|---|---|---|---|");
  for (const r of rows) console.log(r);
}

main().catch((e) => {
  console.error(String((e as Error).message).split(URL).join("[rpc]"));
  process.exit(1);
});

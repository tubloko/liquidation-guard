// Read-only check of the "reduce part of a Jupiter Perps position" transaction against real open positions
// (docs/jupiter-partial-close.md).
//
//   npx tsx scripts/jupiter-reduce-sim.ts [--n 8] [--fraction 0.25] [--pages 1] [--entire] [--usdc]
//
// --entire: the whole position (entirePosition Some(true), size 0); --usdc: longs only, paid out in USDC (the keeper's
// decreasePositionWithInternalSwap; the settlement step is skipped: the instant variant swaps through the aggregator).
// --tpl <file.json>: extra getTransaction results (JSON array) to copy keeper executions from, for pairs whose execution
// is rare (internal-swap executions are a few per thousand transactions).
//
// 1. Collects open positions from recent Jupiter Perps transactions (one per market / side where possible).
// 2. For each: fresh read like the app (lib/tx/flow.ts readFresh), the app's preview (packages/core/src/risk-core/jupiterMath.ts
//    previewReduce), the app's transaction (packages/core/src/tx/reduceBuild.ts) through the guard (packages/core/src/tx/reduceGuard.ts), then
//    simulateTransaction with the owner as fee payer (sigVerify false, replaceRecentBlockhash true).
// 3. Keeper step (request model): the same request followed by the keeper's own decreasePosition4 +
//    closePositionRequest3 (account lists copied from a recent execution of the same market / collateral pair, the
//    keeper as a second, unverified signer, Doves prices as they are on chain). A simulation runs in one slot, so the
//    program stops at its "request updated too recent" check; reaching that check means the keeper instruction accepted
//    every account, the keeper and the oracle prices.
// 4. Settlement: the program's instant variant (instantDecreasePosition2, keeper + API keeper as unverified signers)
//    with the same size and collateralUsdDelta 0, simulated with innerInstructions: its InstantDecreasePositionEvent
//    (execution price, fees, PnL, payout) and the position as the simulation leaves it are compared with the app's math
//    (reduceAfter at the event's price) and with the preview at the mark.
// Nothing is signed or sent. Accounts are printed only as a short hash. RPC: SOLANA_RPC_URL (never printed).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { AddressLookupTableAccount, ComputeBudgetProgram, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { rpc } from "../lib/rpc/client";
import { b64ToBytes } from "@kroklabs/core/jupiter/bytes";
import { b58decode } from "@kroklabs/core/tx/base58";
import { bytesToB64, parseTransaction } from "@kroklabs/core/tx/wire";
import { decodePosition, DISC, POSITION_OFFSETS } from "@kroklabs/core/jupiter/layout";
import { CUSTODIES } from "@kroklabs/core/jupiter/constants";
import { fetchMark } from "../lib/jupiter/prices";
import { readFresh } from "../lib/tx/flow";
import { buildReduceTx, decreaseRequestPda, reduceSlippageBound } from "@kroklabs/core/tx/reduceBuild";
import { assertReduceIntent } from "@kroklabs/core/tx/reduceGuard";
import { closeAllAfter, previewCloseAll, previewReduce, reduceAfter } from "@kroklabs/core/risk-core/jupiterMath";
import { PERPS_PROGRAM_ID, REDUCE_SLIPPAGE_DEFAULT, REDUCE_SLIPPAGE_MAX, USDC_MINT } from "@kroklabs/core/tx/constants";
import { randomCounter } from "@kroklabs/core/tx/build";

const o = { minGapMs: 60, retries: 4 };
const arg = (k: string, d: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const N = Number(arg("n", "8"));
const FRACTION = Number(arg("fraction", "0.25"));
const PAGES = Number(arg("pages", "1"));
const ENTIRE = process.argv.includes("--entire");
const USDC = process.argv.includes("--usdc");
const tag = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 6);
const disc = (name: string) => createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
const D4 = disc("decrease_position4"), DWIS = disc("decrease_position_with_internal_swap"), C3 = disc("close_position_request3"), IDP2 = disc("instant_decrease_position2");
const EVENT_IX = Uint8Array.from([0xe4, 0x45, 0xa5, 0x2e, 0x51, 0xcb, 0x9a, 0x1d]);
const EV_IDP = createHash("sha256").update("event:InstantDecreasePositionEvent").digest().subarray(0, 8);

/** InstantDecreasePositionEvent (on-chain IDL field order), the fields this check needs. */
function decodeInstantDecreaseEvent(d: Uint8Array) {
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  let o = 16;
  const skipKey = () => {
    o += 32;
  };
  const u8 = () => d[o++];
  const u64 = () => ((o += 8), v.getBigUint64(o - 8, true));
  const i64 = () => ((o += 8), v.getBigInt64(o - 8, true));
  skipKey(); u8(); skipKey(); skipKey();
  const positionSizeUsd = u64();
  skipKey(); skipKey();
  const hasProfit = u8() === 1;
  const pnlDelta = u64();
  skipKey(); skipKey();
  const sizeUsdDelta = u64(), transferAmountUsd = u64(), transferToken = u64(), price = u64();
  u64();
  const feeUsd = u64();
  i64();
  if (u8() === 1) skipKey();
  const positionFeeUsd = u64(), fundingFeeUsd = u64(), originalPositionCollateralUsd = u64(), positionCollateralUsd = u64(), priceImpactFeeUsd = u64();
  return { positionSizeUsd, hasProfit, pnlDelta, sizeUsdDelta, transferAmountUsd, transferToken, price, feeUsd, positionFeeUsd, fundingFeeUsd, originalPositionCollateralUsd, positionCollateralUsd, priceImpactFeeUsd };
}

/** instantDecreasePosition2 account lists (22) per (custody, collateralCustody) from recent transactions. */
function instantTemplates(txs: Tx[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const tx of txs) {
    const keys = keysOf(tx);
    for (const ix of tx.transaction.message.instructions) {
      if (keys[ix.programIdIndex] !== PERPS_PROGRAM_ID || !eq8(b58decode(ix.data), IDP2) || ix.accounts.length !== 22) continue;
      const a = ix.accounts.map((i: number) => keys[i]);
      const k = `${a[8]}:${a[10]}`;
      if (!out.has(k)) out.set(k, a);
    }
  }
  return out;
}
/** IDL flags of instantDecreasePosition2: [signer, writable]. */
const IDP2_FLAGS: [boolean, boolean][] = [
  [true, false], [true, false], [true, true], [false, true], [false, false], [false, false], [false, true], [false, true], [false, true], [false, false], [false, true],
  [false, false], [false, true], [false, false], [false, false], [false, true], [false, true], [false, false], [false, false], [false, false], [false, false], [false, false],
];
const eq8 = (a: Uint8Array, b: Uint8Array) => a.length >= 8 && b.every((x, i) => a[i] === x);
const SYM: Record<string, string> = Object.fromEntries(Object.entries(CUSTODIES).map(([k, v]) => [v, k]));

type Tx = any;
const keysOf = (tx: Tx): string[] => [...tx.transaction.message.accountKeys, ...(tx.meta.loadedAddresses?.writable ?? []), ...(tx.meta.loadedAddresses?.readonly ?? [])];

async function recentTxs(pages: number, of = PERPS_PROGRAM_ID, limit = 400): Promise<Tx[]> {
  const out: Tx[] = [];
  let before: string | undefined;
  for (let p = 0; p < pages; p++) {
    const sigs = await rpc<{ signature: string; err: unknown }[]>("getSignaturesForAddress", [of, { limit, before }], o);
    before = sigs.at(-1)?.signature;
    const ok = sigs.filter((s) => !s.err).map((s) => s.signature);
    for (let i = 0; i < ok.length; i += 8) {
      const got = await Promise.all(ok.slice(i, i + 8).map((s) => rpc<Tx>("getTransaction", [s, { encoding: "json", maxSupportedTransactionVersion: 0, commitment: "confirmed" }], o).catch(() => null)));
      out.push(...got.filter(Boolean));
    }
  }
  return out;
}

interface KeeperTpl { exec: Uint8Array; d4: { pubkey: string; isSigner: boolean; isWritable: boolean }[]; c3: { pubkey: string; isSigner: boolean; isWritable: boolean }[]; alts: string[] }
/** Writable flag of account index `i` in a fetched transaction (static keys, then lookup-table writable, then readonly). */
const writableIn = (tx: Tx) => {
  const m = tx.transaction.message, h = m.header, ns = h.numRequiredSignatures, nk = m.accountKeys.length;
  const nW = tx.meta.loadedAddresses?.writable?.length ?? 0;
  return (i: number) => (i < ns ? i < ns - h.numReadonlySignedAccounts : i < nk ? i < nk - h.numReadonlyUnsignedAccounts : i - nk < nW);
};
/** decreasePosition4 + closePositionRequest3 account lists per (custody, collateralCustody), with the source message's
 *  writable flags (the deployed closePositionRequest3 takes 15 accounts, one more than the published IDL). */
function keeperTemplates(txs: Tx[]): Map<string, KeeperTpl> {
  const out = new Map<string, KeeperTpl>();
  for (const tx of txs) {
    const keys = keysOf(tx);
    const m = tx.transaction.message, ns = m.header.numRequiredSignatures;
    const isW = writableIn(tx);
    const ixs = m.instructions.filter((ix: any) => keys[ix.programIdIndex] === PERPS_PROGRAM_ID).map((ix: any) => ({ d: b58decode(ix.data), idx: ix.accounts as number[] }));
    const d4 = ixs.find((x: any) => eq8(x.d, D4) || eq8(x.d, DWIS)), c3 = ixs.find((x: any) => eq8(x.d, C3));
    if (!d4 || !c3 || c3.idx[0] >= ns) continue;
    const swap = eq8(d4.d, DWIS);
    if (d4.idx.length !== (swap ? 22 : 18)) continue;
    const k = `${swap ? "swap:" : ""}${keys[d4.idx[8]]}:${keys[d4.idx[11]]}`;
    if (out.has(k)) continue;
    const acc = (idx: number[]) => idx.map((i, j) => ({ pubkey: keys[i], isSigner: j === 0, isWritable: isW(i) }));
    out.set(k, { exec: swap ? DWIS : D4, d4: acc(d4.idx), c3: acc(c3.idx), alts: (m.addressTableLookups ?? []).map((l: any) => l.accountKey) });
  }
  return out;
}

async function main() {
  console.log("collecting positions and keeper templates from recent Jupiter Perps transactions…");
  const txs = await recentTxs(PAGES);
  // Keepers = the signers of recent closePositionRequest3 instructions; their recent transactions hold executions.
  const keepers = new Map<string, number>();
  for (const tx of txs) {
    const keys = keysOf(tx);
    for (const ix of tx.transaction.message.instructions)
      if (keys[ix.programIdIndex] === PERPS_PROGRAM_ID && eq8(b58decode(ix.data), C3) && ix.accounts[0] < tx.transaction.message.header.numRequiredSignatures)
        keepers.set(keys[ix.accounts[0]], (keepers.get(keys[ix.accounts[0]]) ?? 0) + 1);
  }
  const keeperTxs: Tx[] = [];
  for (const [k] of [...keepers].sort((a, b) => b[1] - a[1]).slice(0, 2)) keeperTxs.push(...(await recentTxs(1, k, 600)));
  const extra: Tx[] = arg("tpl", "") ? JSON.parse(readFileSync(arg("tpl", ""), "utf8")) : [];
  const tpls = keeperTemplates([...txs, ...keeperTxs, ...extra]);
  const itpls = instantTemplates(txs);
  console.log(`keepers ${keepers.size}, keeper txs ${keeperTxs.length}`);
  const cand = new Set<string>();
  for (const tx of txs) for (const k of keysOf(tx)) cand.add(k);
  const all = [...cand];
  const positions: { pubkey: string; key: string }[] = [];
  for (let i = 0; i < all.length; i += 100) {
    const r = await rpc<{ value: ({ data: [string, string]; owner: string } | null)[] }>("getMultipleAccounts", [all.slice(i, i + 100), { encoding: "base64" }], o);
    r.value.forEach((v, j) => {
      if (!v || v.owner !== PERPS_PROGRAM_ID) return;
      const d = b64ToBytes(v.data[0]);
      if (d.length < 210 || !DISC.Position.every((x, k) => d[k] === x)) return;
      const p = decodePosition(d);
      if (p.sizeUsd < 50_000_000n) return; // >= $50 so 25 % stays above dust
      if (USDC && p.side !== "long") return;
      positions.push({ pubkey: all[i + j], key: `${SYM[p.custody]} ${p.side} ${SYM[p.collateralCustody]}` });
    });
  }
  // Spread over market/side/collateral combinations.
  const byKey = new Map<string, string[]>();
  for (const p of positions) byKey.set(p.key, [...(byKey.get(p.key) ?? []), p.pubkey]);
  const pick: string[] = [];
  for (let round = 0; pick.length < N && round < 10; round++) for (const [, v] of byKey) if (v[round] && pick.length < N) pick.push(v[round]);
  console.log(`${positions.length} open positions, ${byKey.size} kinds, ${tpls.size} keeper / ${itpls.size} instant templates; checking ${pick.length}`);

  const rows: string[] = [];
  for (const pos of pick) {
    let line = `${tag(pos)}`;
    try {
      const posAcc = await rpc<{ value: { data: [string, string] } }>("getAccountInfo", [pos, { encoding: "base64" }], o);
      const pp = decodePosition(b64ToBytes(posAcc.value.data[0]));
      const fresh = await readFresh(pos, pp.custody, pp.collateralCustody, o);
      const market = SYM[pp.custody] as "SOL" | "ETH" | "BTC";
      const mark = await fetchMark(market);
      const sizeUsdDelta = ENTIRE ? 0n : (fresh.core.sizeUsd * BigInt(Math.round(FRACTION * 1e4))) / 10_000n;
      const nowSec = Math.floor(Date.now() / 1000);
      const st = { core: fresh.core, custody: fresh.custody, collateralCustody: fresh.collateralCustody };
      const pv = ENTIRE ? null : previewReduce(st, sizeUsdDelta, mark, nowSec);
      const cp = ENTIRE ? previewCloseAll(st, mark, nowSec) : null;
      const desiredMint = USDC ? USDC_MINT : fresh.inputMint;
      const bh = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }], o);
      const counter = randomCounter();
      const priceSlippage = reduceSlippageBound(fresh.ref.side, mark, REDUCE_SLIPPAGE_DEFAULT);
      const built = buildReduceTx({ position: fresh.ref, desiredMint, sizeUsdDelta, entire: ENTIRE, priceSlippage, counter, recentBlockhash: bh.value.blockhash });
      const lo = reduceSlippageBound(fresh.ref.side, mark, fresh.ref.side === "long" ? REDUCE_SLIPPAGE_MAX : 0);
      const hi = reduceSlippageBound(fresh.ref.side, mark, fresh.ref.side === "long" ? 0 : REDUCE_SLIPPAGE_MAX);
      const g = assertReduceIntent(built.tx.serialize(), {
        wallet: fresh.ref.owner, position: fresh.ref, desiredMint, entire: ENTIRE, sizeUsdDelta, sizeUsdBefore: fresh.core.sizeUsd, slippage: { min: lo, max: hi },
      });
      const sim = await rpc<{ value: { err: unknown; logs: string[] | null; unitsConsumed?: number } }>("simulateTransaction", [bytesToB64(built.tx.serialize()), { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }], o);
      line += ` | ${market} ${fresh.ref.side} ${SYM[pp.collateralCustody]} size $${(Number(fresh.core.sizeUsd) / 1e6).toFixed(0)}${ENTIRE ? " (whole)" : ""}${USDC ? " → USDC" : ""} | request sim ${sim.value.err === null ? "OK" : "FAIL " + JSON.stringify(sim.value.err)} ${sim.value.unitsConsumed ?? "?"} CU | guard OK (${g.kinds.map((k) => k.kind).join(",")})`;
      if (sim.value.err !== null) console.log((sim.value.logs ?? []).slice(-6).join("\n"));

      const request = decreaseRequestPda(pos, counter);
      // Request transaction's own instructions without its ComputeBudget pair.
      const ours = parseTransaction(built.tx.serialize()).message.instructions.slice(2).map((ix) => new TransactionInstruction({
        programId: new PublicKey(ix.programId), data: Buffer.from(ix.data), keys: ix.accounts.map((a) => ({ pubkey: new PublicKey(a.pubkey), isSigner: a.isSigner, isWritable: a.isWritable })),
      }));
      // Keeper step.
      const tpl = tpls.get(`${USDC ? "swap:" : ""}${pp.custody}:${pp.collateralCustody}`);
      if (!tpl) line += " | keeper step: no recent execution of this pair to copy";
      else {
      const sub = (list: KeeperTpl["d4"], map: Record<number, string>) => list.map((a, i) => ({ pubkey: new PublicKey(map[i] ?? a.pubkey), isSigner: a.isSigner, isWritable: a.isWritable }));
      const d4 = new TransactionInstruction({ programId: new PublicKey(PERPS_PROGRAM_ID), data: Buffer.from(tpl.exec), keys: sub(tpl.d4, { 1: fresh.ref.owner, 5: request, 6: built.positionRequestAta, 7: pos }) });
      const c3 = new TransactionInstruction({ programId: new PublicKey(PERPS_PROGRAM_ID), data: Buffer.from(C3), keys: sub(tpl.c3, { 1: fresh.ref.owner, 2: built.receivingAccount, 4: request, 5: built.positionRequestAta, 6: pos, 8: desiredMint }) });
      // The keeper's own lookup tables keep the combined transaction under the size limit.
      const alts: AddressLookupTableAccount[] = [];
      for (const a of tpl.alts) {
        const r = await rpc<{ value: { data: [string, string] } | null }>("getAccountInfo", [a, { encoding: "base64" }], o);
        if (r.value) alts.push(new AddressLookupTableAccount({ key: new PublicKey(a), state: AddressLookupTableAccount.deserialize(b64ToBytes(r.value.data[0])) }));
      }
      const msg = new TransactionMessage({ payerKey: new PublicKey(fresh.ref.owner), recentBlockhash: bh.value.blockhash, instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }), ...ours, d4, c3] }).compileToV0Message(alts);
      const ktx = new VersionedTransaction(msg);
      if (process.env.DEBUG_SIZE) console.log("static", msg.staticAccountKeys.length, "lookups", msg.addressTableLookups.map((l) => l.writableIndexes.length + l.readonlyIndexes.length), "ixs", msg.compiledInstructions.map((c) => `${msg.staticAccountKeys[c.programIdIndex]?.toBase58().slice(0, 4)}:${c.data.length}/${c.accountKeyIndexes.length}`).join(" "));
      const ks = await rpc<{ value: { err: unknown; logs: string[] | null; unitsConsumed?: number; accounts: ({ data: [string, string]; lamports: number } | null)[] } }>("simulateTransaction", [
        bytesToB64(ktx.serialize()),
        { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", accounts: { encoding: "base64", addresses: [pos, built.receivingAccount, request] } },
      ], o);
      const errs = JSON.stringify(ks.value.err);
      line += ks.value.err === null ? " | keeper step: executed (unexpected in one slot)" : /6042/.test(errs) ? " | keeper step: accepted up to the timing check (6042)" : ` | keeper step FAIL ${errs}`;
      if (ks.value.err !== null && !/6042/.test(errs)) console.log((ks.value.logs ?? []).filter((l) => /Error|error|failed/.test(l)).slice(-4).join("\n"));
      }

      // Settlement through the instant variant (same size, collateralUsdDelta 0).
      const it = USDC ? undefined : itpls.get(`${pp.custody}:${pp.collateralCustody}`);
      if (USDC) line += " | settlement: USDC path checked against mainnet internal-swap events (test/reducePosition.test.ts)";
      else if (!it) {
        line += " | settlement: no instant template";
      } else {
        const sub: Record<number, string> = { 2: fresh.ref.owner, 3: built.receivingAccount, 7: pos, 13: fresh.inputMint, 14: PERPS_PROGRAM_ID, 15: request, 16: built.positionRequestAta };
        const opt = ENTIRE ? 2 : 1; // entirePosition: Some(true) | None
        const data = new Uint8Array(8 + 8 + 8 + 8 + opt + 8 + 8);
        const dv = new DataView(data.buffer);
        data.set(IDP2, 0);
        dv.setBigUint64(8, 0n, true);
        dv.setBigUint64(16, sizeUsdDelta, true);
        dv.setBigUint64(24, priceSlippage, true);
        if (ENTIRE) (data[32] = 1), (data[33] = 1);
        else data[32] = 0;
        // requestTime: the API stamps it when it builds (observed 10-30 s before execution); "now" fails InvalidRequestTime.
        dv.setBigInt64(32 + opt, BigInt(Math.floor(Date.now() / 1000) - 20), true);
        dv.setBigUint64(40 + opt, counter, true);
        const ix = new TransactionInstruction({
          programId: new PublicKey(PERPS_PROGRAM_ID), data: Buffer.from(data),
          keys: it.map((k, i) => ({ pubkey: new PublicKey(sub[i] ?? k), isSigner: IDP2_FLAGS[i][0], isWritable: IDP2_FLAGS[i][1] })),
        });
        const itx = new VersionedTransaction(new TransactionMessage({ payerKey: new PublicKey(fresh.ref.owner), recentBlockhash: bh.value.blockhash, instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 }), ...ours.filter((x) => !x.programId.equals(new PublicKey(PERPS_PROGRAM_ID))), ix] }).compileToV0Message());
        const rcvBefore = await rpc<{ value: { amount: string } }>("getTokenAccountBalance", [built.receivingAccount], o).then((r) => BigInt(r.value.amount)).catch(() => 0n);
        const is = await rpc<{ value: { err: unknown; logs: string[] | null; innerInstructions?: { instructions: { programIdIndex: number; data: string }[] }[]; accounts: ({ data: [string, string] } | null)[] } }>("simulateTransaction", [
          bytesToB64(itx.serialize()),
          { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", innerInstructions: true, accounts: { encoding: "base64", addresses: [pos, built.receivingAccount] } },
        ], o);
        if (is.value.err !== null) {
          line += /6052/.test(JSON.stringify(is.value.err)) ? " | settlement skipped: position updated moments ago (6052)" : ` | settlement FAIL ${JSON.stringify(is.value.err)}`;
          if (pv) line += ` | preview@mark liq ${pv.liqBefore.toFixed(2)}→${pv.liqAfter.toFixed(2)} dist ${(pv.distBefore * 100).toFixed(1)}%→${(pv.distAfter * 100).toFixed(1)}% lev ${pv.leverageBefore.toFixed(1)}→${pv.leverageAfter.toFixed(1)}`;
          console.log((is.value.logs ?? []).filter((l) => /Error|error|failed/.test(l)).slice(-4).join("\n"));
        } else {
          let ev: ReturnType<typeof decodeInstantDecreaseEvent> | null = null;
          for (const g of is.value.innerInstructions ?? []) for (const inner of g.instructions) {
            if (typeof inner.data !== "string") continue;
            const d = b58decode(inner.data);
            if (eq8(d, EVENT_IX) && EV_IDP.every((x, i) => d[8 + i] === x)) ev = decodeInstantDecreaseEvent(d);
          }
          const pa = b64ToBytes(is.value.accounts[0]!.data[0]);
          const pv2 = new DataView(pa.buffer, pa.byteOffset, pa.byteLength);
          const sizeAfter = pv2.getBigUint64(POSITION_OFFSETS.sizeUsd, true), collAfter = pv2.getBigUint64(POSITION_OFFSETS.collateralUsd, true);
          const ra = is.value.accounts[1];
          const rcvAfter = ra ? new DataView(b64ToBytes(ra.data[0]).buffer).getBigUint64(64, true) : 0n;
          const u = (x: bigint) => (Number(x) / 1e6).toFixed(2);
          line += ` | settlement OK size ${u(fresh.core.sizeUsd)}→${u(sizeAfter)} coll ${u(fresh.core.collateralUsd)}→${u(collAfter)} payout +${(rcvAfter - rcvBefore).toString()} units`;
          if (ev) {
            const now2 = BigInt(Math.floor(Date.now() / 1000));
            const ours2 = ENTIRE ? closeAllAfter(fresh.core, fresh.custody, fresh.collateralCustody, ev.price, now2) : reduceAfter(fresh.core, fresh.custody, fresh.collateralCustody, sizeUsdDelta, ev.price, now2);
            const collOurs = ENTIRE ? 0n : (ours2 as ReturnType<typeof reduceAfter>).core.collateralUsd;
            const d = (a: bigint, b: bigint) => (Number(a - b) / 1e6).toFixed(4);
            line += ` | event px ${u(ev.price)} sizeΔ ${u(ev.sizeUsdDelta)} fee ${u(ev.feeUsd)} (ours ${u(ours2.fee)}, Δ ${d(ours2.fee, ev.feeUsd)}) posFee Δ ${d(ours2.closeFee, ev.positionFeeUsd)} borrow Δ ${d(ours2.borrowFee, ev.fundingFeeUsd)} pnl ${ev.hasProfit ? "+" : "-"}${u(ev.pnlDelta)} (Δ ${d(ours2.pnl < 0n ? -ours2.pnl : ours2.pnl, ev.pnlDelta)}) collAfter Δ ${d(collOurs, collAfter)} payout $${u(ev.transferAmountUsd)} (ours ${u(ours2.receive)}, Δ ${d(ours2.receive, ev.transferAmountUsd)})`;
            if (pv) line += ` | preview@mark liq ${pv.liqBefore.toFixed(2)}→${pv.liqAfter.toFixed(2)} dist ${(pv.distBefore * 100).toFixed(1)}%→${(pv.distAfter * 100).toFixed(1)}%`;
            if (cp) line += ` | preview@mark payout $${cp.receiveUsd.toFixed(2)}`;
          } else line += " | no event";
        }
      }
    } catch (e) {
      line += ` | ERROR ${(e as Error).message.slice(0, 200)}`;
      if (process.env.DEBUG_SIZE) console.log((e as Error).stack);
    }
    rows.push(line);
    console.log(line);
  }
  console.log("\n" + rows.join("\n"));
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

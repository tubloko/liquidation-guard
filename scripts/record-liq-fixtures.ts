// Turns recorded liquidation transactions (getTransaction JSON, saved outside the repo) into the decoder fixtures
// test/fixtures/liq-history/transactions.json, with no real wallet, account or signature:
//   - every account that is not a program, a mint, or a protocol account listed in test/known-accounts.json is replaced
//     by a synthetic key (test/synthetic.ts, label "liq-history/<name>/k<NN>"), in the key lists, in every instruction's
//     data, in event payloads ("Program data:" / "Program return:") and in log text; event fields that hold a wallet
//     but are not in the key list (Jupiter's owner, marginfi's signer / authority, Jupiter Lend's signer / to) are
//     replaced the same way;
//   - signatures become synthetic bytes; token balances keep mint and amount only; fees, rewards and compute data go.
// The labels are appended to test/known-accounts.json ("synthetic"). The decoded numbers of every fixture are checked
// to be identical before and after scrubbing (the script fails otherwise).
// Usage: npx tsx scripts/record-liq-fixtures.ts <raw dir> name=file.json [name=file.json …]
import fs from "node:fs";
import path from "node:path";
import { b58decode, b58encode } from "@kroklabs/core/tx/base58";
import { b64ToBytes } from "@kroklabs/core/jupiter/bytes";
import { CUSTODIES, JLP_POOL } from "@kroklabs/core/jupiter/constants";
import { syntheticBytes, syntheticKey } from "../test/synthetic";
import { accountKeys, instructions, programData, type TxJson } from "../lib/liqHistory/txjson";
import { jupiterLiquidations, LIQ_EVENT_DISC } from "../lib/liqHistory/jupiter";
import { kaminoLiquidations } from "../lib/liqHistory/kamino";
import { marginfiLiquidations } from "../lib/liqHistory/marginfi";
import { jlendRaw } from "../lib/liqHistory/jlend";
import { MARGINFI_PROGRAM } from "@kroklabs/core/lending/marginfi";
import { JLEND_VAULTS_PROGRAM } from "@kroklabs/core/lending/jlend";
import { KAMINO_MAIN_MARKET } from "@kroklabs/core/lending/kamino";

const [dir, ...pairs] = process.argv.slice(2);
const KNOWN = "test/known-accounts.json";
const OUT = "test/fixtures/liq-history/transactions.json";
const known = JSON.parse(fs.readFileSync(KNOWN, "utf8")) as { protocol: Record<string, string>; synthetic: Record<string, string> } & Record<string, unknown>;
const toB64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
const eq = (a: Uint8Array, o: number, b: Uint8Array) => b.every((x, i) => a[o + i] === x);

function scrub(name: string, tx: TxJson): TxJson {
  const programs = new Set(instructions(tx).map((i) => i.program));
  const mints = new Set([...(tx.meta?.preTokenBalances ?? []), ...(tx.meta?.postTokenBalances ?? [])].map((b) => b.mint));
  const keep = (k: string) => k in known.protocol || programs.has(k) || mints.has(k) || Object.values(CUSTODIES).includes(k as never) || k === JLP_POOL || k === KAMINO_MAIN_MARKET || /^Sysvar|^1111111111111111/.test(k);
  const real = new Set(accountKeys(tx).filter((k) => !keep(k)));
  // Wallet fields inside events that need not be in the key list.
  const add = (b: Uint8Array, o: number) => b.length >= o + 32 && real.add(b58encode(b.subarray(o, o + 32)));
  for (const ix of instructions(tx)) if (ix.inner && ix.data.length >= 362 && eq(ix.data, 8, LIQ_EVENT_DISC)) (add(ix.data, 16), add(ix.data, 194));
  for (const d of programData(tx, MARGINFI_PROGRAM)) {
    if (d[8] === 1) add(d, 9); // AccountEventHeader.signer = Some
    for (let o = 0; o + 32 <= Math.min(d.length, 300); o++) {
      const k = b58encode(d.subarray(o, o + 32));
      if (accountKeys(tx).includes(k) && !keep(k)) real.add(k);
    }
    add(d, d[8] === 1 ? 73 : 41); // header authority
  }
  for (const d of programData(tx, JLEND_VAULTS_PROGRAM)) if (d.length >= 88 && d[0] === 0x9a) (add(d, 8), add(d, 56));
  for (const k of [...real]) if (keep(k)) real.delete(k);
  // Kept accounts that are not listed yet: programs this transaction runs and token mints (never a wallet).
  for (const k of accountKeys(tx))
    if (!(k in known.protocol) && !real.has(k)) {
      const kind = programs.has(k) ? "program" : mints.has(k) ? "token mint" : k === KAMINO_MAIN_MARKET ? "Kamino main market" : Object.values(CUSTODIES).includes(k as never) ? "Jupiter Perps custody" : k === JLP_POOL ? "JLP pool" : /^Sysvar/.test(k) ? "sysvar" : "protocol account";
      known.protocol[k] = `${kind} (liquidation-history fixtures)`;
    }
  const map = new Map<string, string>();
  [...real].sort().forEach((k, i) => {
    const label = `liq-history/${name}/k${String(i).padStart(2, "0")}`;
    const s = syntheticKey(label);
    map.set(k, s);
    known.synthetic[label] = s;
  });
  const pairsB = [...map].map(([r, s]) => [b58decode(r), b58decode(s)] as const);
  const swapBytes = (b: Uint8Array) => {
    const out = new Uint8Array(b);
    for (let o = 0; o + 32 <= out.length; o++) for (const [r, s] of pairsB) if (eq(out, o, r)) out.set(s, o);
    return out;
  };
  const swapKey = (k: string) => map.get(k) ?? k;
  const swapText = (t: string) => t.replace(/[1-9A-HJ-NP-Za-km-z]{32,44}/g, (m) => map.get(m) ?? m);
  const swapIx = (ix: { programIdIndex: number; accounts: number[]; data: string; stackHeight?: number | null }) => ({
    programIdIndex: ix.programIdIndex,
    accounts: ix.accounts,
    data: b58encode(swapBytes(b58decode(ix.data))), // stored as "b64:…" below (a 32-byte base58 string reads like an address)
    ...(ix.stackHeight !== undefined ? { stackHeight: ix.stackHeight } : {}),
  });
  const logs = (tx.meta?.logMessages ?? []).map((l) => {
    let m = /^Program data: (.+)$/.exec(l);
    if (m) return `Program data: ${toB64(swapBytes(b64ToBytes(m[1].trim())))}`;
    m = /^Program return: (\S+) (.+)$/.exec(l);
    if (m) return `Program return: ${m[1]} ${toB64(swapBytes(b64ToBytes(m[2].trim())))}`;
    return swapText(l);
  });
  const bal = (b: NonNullable<NonNullable<TxJson["meta"]>["preTokenBalances"]>) => b.map((x) => ({ accountIndex: x.accountIndex, mint: x.mint, uiTokenAmount: { amount: x.uiTokenAmount.amount, decimals: x.uiTokenAmount.decimals } }));
  const la = tx.meta?.loadedAddresses;
  return {
    blockTime: tx.blockTime,
    slot: tx.slot,
    meta: {
      err: tx.meta?.err ?? null,
      logMessages: logs,
      innerInstructions: (tx.meta?.innerInstructions ?? []).map((g) => ({ index: g.index, instructions: g.instructions.map(swapIx) })),
      loadedAddresses: { writable: (la?.writable ?? []).map(swapKey), readonly: (la?.readonly ?? []).map(swapKey) },
      preTokenBalances: bal(tx.meta?.preTokenBalances ?? []),
      postTokenBalances: bal(tx.meta?.postTokenBalances ?? []),
    },
    transaction: {
      signatures: [b58encode(new Uint8Array([...syntheticBytes(`liq-history/${name}/sig-a`), ...syntheticBytes(`liq-history/${name}/sig-b`)]))],
      message: { accountKeys: tx.transaction.message.accountKeys.map(swapKey), instructions: tx.transaction.message.instructions.map(swapIx) },
    },
  };
}

/** Instruction data as "b64:<base64>" in the file; test/liqHistory.test.ts turns it back into base58. */
const storeData = (tx: TxJson): TxJson => {
  const conv = <T extends { data: string }>(ix: T): T => ({ ...ix, data: `b64:${toB64(b58decode(ix.data))}` });
  return {
    ...tx,
    meta: tx.meta && { ...tx.meta, innerInstructions: (tx.meta.innerInstructions ?? []).map((g) => ({ ...g, instructions: g.instructions.map(conv) })) },
    transaction: { ...tx.transaction, message: { ...tx.transaction.message, instructions: tx.transaction.message.instructions.map(conv) } },
  };
};

const numbers = (tx: TxJson) =>
  JSON.stringify(
    [...jupiterLiquidations(tx), ...kaminoLiquidations(tx), ...marginfiLiquidations(tx)].map(({ account: _a, tx: _t, ...rest }) => rest).concat(
      jlendRaw(tx).map((r) => ({ col: String(r.colRaw), debt: String(r.debtRaw), s: r.supplyMint, b: r.borrowMint }) as never),
    ),
  );

const out: Record<string, TxJson> = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, "utf8")) : {};
for (const p of pairs) {
  const [name, file] = p.split("=");
  const raw = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")) as TxJson;
  const s = scrub(name, raw);
  if (numbers(s) !== numbers(raw)) throw new Error(`${name}: decoded numbers changed by scrubbing`);
  out[name] = storeData(s);
  console.log(`${name}: ${numbers(s).length} chars of decoded output, identical after scrubbing`);
}
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(out, null, 1) + "\n");
fs.writeFileSync(KNOWN, JSON.stringify(known, null, 1) + "\n");

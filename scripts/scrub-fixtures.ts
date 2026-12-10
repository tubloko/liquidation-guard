// Replaces real wallets in recorded fixtures with synthetic keys (test/synthetic.ts). Applied once on 2026-12-04 to
// packages/core/test/fixtures/sp2/add-collateral.json and the Phoenix trader states; run it again on any fixture re-recorded in
// those formats. Jupiter fixtures are rekeyed by scripts/record-fixtures.ts when they are recorded.
//
//   npx tsx scripts/scrub-fixtures.ts sp2 packages/core/test/fixtures/sp2/add-collateral.json
//   npx tsx scripts/scrub-fixtures.ts phoenix packages/core/test/fixtures/phoenix/trader-state-*.json
//
// sp2 (real mainnet transactions + simulated messages): every account that is not a protocol account becomes either
// a synthetic root key (signers, owners, fee payers, transfer targets, lookup tables) or, when it is a derived account,
// the same derivation from the synthetic keys (position PDA, position-request PDA, ATAs). Keys are swapped inside the
// transaction / message bytes; the recent blockhash and slot are dropped (replaced / removed), and each landed
// transaction is re-signed by the synthetic signers, so its signatures are valid for the rewritten message.
import fs from "node:fs";
import { createPrivateKey, sign } from "node:crypto";
import { PublicKey, VersionedTransaction } from "@solana/web3.js";
import { b64ToBytes } from "@kroklabs/core/jupiter/bytes";
import { CUSTODIES, MARKET_MINTS } from "@kroklabs/core/jupiter/constants";
import { positionPda } from "@kroklabs/core/jupiter/pdas";
import { ataAddress, perpetualsPda, positionRequestPda } from "@kroklabs/core/tx/build";
import * as C from "@kroklabs/core/tx/constants";
import { decodeCreateIncreasePositionMarketRequest } from "@kroklabs/core/tx/encode";
import { parseMessage, parseTransaction, bytesToB64, type Loaded } from "@kroklabs/core/tx/wire";
import { b58encode } from "@kroklabs/core/tx/base58";
import { syntheticBytes, syntheticKey, syntheticKeypair } from "../test/synthetic";

const PROTOCOL = new Set<string>([
  C.PERPS_PROGRAM_ID, C.JLP_POOL, C.EVENT_AUTHORITY, C.COMPUTE_BUDGET_PROGRAM_ID, C.SYSTEM_PROGRAM_ID, C.TOKEN_PROGRAM_ID,
  C.ASSOCIATED_TOKEN_PROGRAM_ID, C.WSOL_MINT, C.USDC_MINT, C.USDT_MINT, perpetualsPda(), ...Object.values(CUSTODIES), ...Object.values(MARKET_MINTS),
]);
const MINTS = [C.WSOL_MINT, C.USDC_MINT, C.USDT_MINT];
const write = (file: string, x: unknown) => fs.writeFileSync(file, JSON.stringify(x, null, 1) + "\n");

type Rel =
  | { kind: "position"; owner: string; custody: string; coll: string; side: "long" | "short" }
  | { kind: "ata"; mint: string; owner: string }
  | { kind: "request"; position: string; counter: bigint };

function scrubSp2(file: string) {
  const fx = JSON.parse(fs.readFileSync(file, "utf8"));
  const seen: string[] = [];
  const alts = new Set<string>();
  const add = (k: string) => void (!PROTOCOL.has(k) && !seen.includes(k) && seen.push(k));
  const msgs: { m: ReturnType<typeof parseMessage> }[] = [];
  for (const l of fx.landed) {
    const tx = VersionedTransaction.deserialize(b64ToBytes(l.transactionBase64));
    tx.message.staticAccountKeys.forEach((k) => add(k.toBase58()));
    for (const t of tx.message.addressTableLookups ?? []) (add(t.accountKey.toBase58()), alts.add(t.accountKey.toBase58()));
    [...l.loadedAddresses.writable, ...l.loadedAddresses.readonly].forEach(add);
    msgs.push({ m: parseTransaction(b64ToBytes(l.transactionBase64), l.loadedAddresses as Loaded).message });
  }
  for (const s of fx.simulated) {
    const m = parseMessage(b64ToBytes(s.messageBase64));
    m.staticKeys.forEach(add);
    [s.owner, s.position, s.positionRequest, s.positionRequestAta].forEach(add);
    msgs.push({ m });
  }

  // Derived accounts, each relation verified against the real keys before it is trusted.
  const rel = new Map<string, Rel>();
  const tryRel = (k: string, r: Rel, real: string) => k === real && !PROTOCOL.has(k) && !rel.has(k) && rel.set(k, r);
  for (const { m } of msgs)
    for (const ix of m.instructions.filter((i) => i.programId === C.PERPS_PROGRAM_ID)) {
      let a: ReturnType<typeof decodeCreateIncreasePositionMarketRequest>;
      try {
        a = decodeCreateIncreasePositionMarketRequest(ix.data);
      } catch {
        continue;
      }
      const [owner, funding, , , position, request, requestAta, custody, coll, mint] = ix.accounts.map((x) => x.pubkey);
      tryRel(position, { kind: "position", owner, custody, coll, side: a.side }, positionPda(owner, custody, coll, a.side));
      tryRel(funding, { kind: "ata", mint, owner }, ataAddress(mint, owner));
      tryRel(request, { kind: "request", position, counter: a.counter }, positionRequestPda(position, a.counter));
      tryRel(requestAta, { kind: "ata", mint, owner: request }, ataAddress(mint, request));
    }
  for (const k of seen)
    if (!rel.has(k)) for (const owner of seen) for (const mint of MINTS) if (owner !== k) tryRel(k, { kind: "ata", mint, owner }, ataAddress(mint, owner));

  // Synthetic roots in order of first appearance.
  const label = new Map<string, string>();
  let nw = 0, nt = 0;
  for (const k of seen)
    if (!rel.has(k)) label.set(k, alts.has(k) ? `sp2/lookup-table-${String(++nt).padStart(2, "0")}` : `sp2/wallet-${String(++nw).padStart(2, "0")}`);
  const memo = new Map<string, string>();
  const to = (k: string): string => {
    if (PROTOCOL.has(k)) return k;
    if (memo.has(k)) return memo.get(k)!;
    const r = rel.get(k);
    const v = !r
      ? syntheticKey(label.get(k)!)
      : r.kind === "position"
        ? positionPda(to(r.owner), r.custody, r.coll, r.side)
        : r.kind === "ata"
          ? ataAddress(r.mint, to(r.owner))
          : positionRequestPda(to(r.position), r.counter);
    memo.set(k, v);
    return v;
  };
  const signerOf = new Map([...label].map(([, l]) => [syntheticKey(l), l]));

  const swapKeys = (bytes: Uint8Array) => {
    const b = Buffer.from(bytes);
    for (const k of seen) {
      const from = Buffer.from(new PublicKey(k).toBytes()), into = Buffer.from(new PublicKey(to(k)).toBytes());
      for (let i = b.indexOf(from); i !== -1; i = b.indexOf(from, i + 32)) into.copy(b, i);
    }
    return new Uint8Array(b);
  };
  const blockhashOffset = (msg: Uint8Array) => {
    const v0 = (msg[0] & 0x80) !== 0;
    const nKeys = msg[(v0 ? 1 : 0) + 3];
    if (nKeys > 127) throw new Error("shortvec key count > 127");
    return (v0 ? 1 : 0) + 4 + 32 * nKeys;
  };

  fx.source =
    "spikes/sp2 (2026-12-01): mainnet createIncreasePositionMarketRequest txs with sizeUsdDelta=0 and the spike builder messages that simulated OK. " +
    "Wallets replaced by synthetic keys (scripts/scrub-fixtures.ts, test/synthetic.ts), derived accounts re-derived, blockhash replaced, landed txs re-signed by the synthetic signers, slot dropped.";
  fx.landed = fx.landed.map((l: any, i: number) => {
    const raw = b64ToBytes(l.transactionBase64);
    const n = raw[0];
    if (n > 127) throw new Error("signature count > 127");
    const msg = swapKeys(raw.subarray(1 + 64 * n));
    msg.set(syntheticBytes(`sp2/landed-${i + 1}/blockhash`), blockhashOffset(msg));
    const signers = parseMessage(msg).staticKeys.slice(0, n);
    const sigs = signers.map((k) => {
      const l = signerOf.get(k);
      if (!l) throw new Error("signer is not a synthetic root");
      const seed = syntheticKeypair(l).secretKey.subarray(0, 32);
      const key = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]), format: "der", type: "pkcs8" });
      return new Uint8Array(sign(null, msg, key));
    });
    const out = new Uint8Array(raw.length);
    out[0] = n;
    sigs.forEach((s, j) => out.set(s, 1 + 64 * j));
    out.set(msg, 1 + 64 * n);
    const { slot: _slot, ...rest } = l;
    return {
      ...rest,
      signature: b58encode(sigs[0]),
      transactionBase64: bytesToB64(out),
      loadedAddresses: Object.fromEntries(Object.entries<string[]>(l.loadedAddresses).map(([k, v]) => [k, v.map(to)])),
    };
  });
  fx.simulated = fx.simulated.map((s: any) => ({
    ...s,
    position: to(s.position), owner: to(s.owner), positionRequest: to(s.positionRequest), positionRequestAta: to(s.positionRequestAta),
    messageBase64: bytesToB64(swapKeys(b64ToBytes(s.messageBase64))),
  }));
  write(file, fx);
  const roots = [...label.values()];
  console.log(`${file}: ${roots.filter((l) => l.includes("wallet")).length} wallets and ${roots.filter((l) => l.includes("lookup")).length} lookup table(s) -> synthetic, ${rel.size} derived accounts re-derived, ${fx.landed.length} txs re-signed`);
}

/** Phoenix trader states: the authority is already a placeholder; escrow request senders are wallets too. The text
 *  is edited in place (the API's JSON layout is kept). */
function scrubPhoenix(files: string[]) {
  const label = new Map<string, string>();
  for (const file of files) {
    let text = fs.readFileSync(file, "utf8");
    const fx = JSON.parse(text);
    let n = 0;
    for (const sub of fx.snapshot?.subaccounts ?? [])
      for (const e of sub.escrowRequests ?? []) {
        const k = e.senderAuthority;
        if (typeof k !== "string" || k.startsWith("TEST_") || [...label.values()].some((l) => syntheticKey(l) === k)) continue;
        if (!label.has(k)) label.set(k, `phoenix/escrow-sender-${String(label.size + 1).padStart(2, "0")}`);
        text = text.split(`"${k}"`).join(`"${syntheticKey(label.get(k)!)}"`);
        n++;
      }
    if (n) fs.writeFileSync(file, text);
    console.log(`${file}: ${n} escrow sender(s) replaced`);
  }
}

const [mode, ...files] = process.argv.slice(2);
if (mode === "sp2") files.forEach(scrubSp2);
else if (mode === "phoenix") scrubPhoenix(files);
else throw new Error("usage: scrub-fixtures.ts sp2 <file> | phoenix <files...>");

// Guard (user decision 2026-12-04): fixtures, tests, scripts and docs hold no real user / trader / signer / fee-payer
// wallet. Every Solana address found in them must be a protocol account or placeholder listed in
// test/known-accounts.json, a synthetic key (test/synthetic.ts), or an account derived from one of those (position
// PDAs, position-request PDAs, ATAs), recomputed here. Text files are scanned for base58 strings of 32-44 chars that
// decode to 32 bytes; JSON fixtures by value and key; Jupiter Position bytes and the sp2 transaction bytes are decoded.
import fs from "node:fs";
import path from "node:path";
import { createPublicKey, verify } from "node:crypto";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PublicKey, VersionedMessage, VersionedTransaction } from "@solana/web3.js";
import { b64ToBytes } from "@kroklabs/core/jupiter/bytes";
import { CUSTODIES } from "@kroklabs/core/jupiter/constants";
import { DISC, decodePosition } from "@kroklabs/core/jupiter/layout";
import { walletPositionPdas } from "@kroklabs/core/jupiter/pdas";
import { b58decode, b58encode } from "@kroklabs/core/tx/base58";
import { ataAddress, positionRequestPda } from "@kroklabs/core/tx/build";
import { PERPS_PROGRAM_ID, USDC_MINT, USDT_MINT, WSOL_MINT } from "@kroklabs/core/tx/constants";
import { decodeCreateIncreasePositionMarketRequest } from "@kroklabs/core/tx/encode";
import { parseMessage, parseTransaction, type Loaded } from "@kroklabs/core/tx/wire";
import { syntheticKey } from "./synthetic";
import { decodeMarket as decodeGmMarket, decodePosition as decodeGmPosition } from "@kroklabs/core/gmtrade/layout";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ALLOWLIST = "test/known-accounts.json";
const known = JSON.parse(fs.readFileSync(path.join(ROOT, ALLOWLIST), "utf8")) as {
  protocol: Record<string, string>;
  placeholders: Record<string, string>;
  synthetic: Record<string, string>;
};
// packages/core is the open core (mirrored to a public repo): its tests, fixtures, README and docs are scanned too (its src,
// like lib/, holds protocol constants only).
const SCAN = ["README.md", ".env.example", "docs", "test", "scripts", "packages/core/README.md", "packages/core/test", "packages/core/docs"];
const SKIP_DIRS = new Set(["node_modules", "dist"]);
const TEXT = /\.(md|ts|tsx|mjs|js|json|ya?ml|txt|example)$|^\.env\.example$/;

function files(): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) return;
    if (fs.statSync(abs).isDirectory()) {
      for (const e of fs.readdirSync(abs)) if (!SKIP_DIRS.has(e)) walk(path.join(rel, e));
    }
    else if (TEXT.test(path.basename(rel)) && rel !== ALLOWLIST) out.push(rel);
  };
  SCAN.forEach(walk);
  return out;
}

const isKey = (s: string) => {
  try {
    const b = b58decode(s);
    return b.length === 32 && b58encode(b) === s;
  } catch {
    return false;
  }
};
// Not inside a longer base58 / base64 run (base64 account data is decoded separately where it can hold a wallet).
const IN_TEXT = /(?<![A-Za-z0-9+/])[1-9A-HJ-NP-Za-km-z]{32,44}(?![A-Za-z0-9+/=])/g;
const WHOLE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function addressesIn(rel: string): string[] {
  const text = fs.readFileSync(path.join(ROOT, rel), "utf8");
  const out: string[] = [];
  if (rel.endsWith(".json")) {
    const walk = (x: unknown): void => {
      if (Array.isArray(x)) x.forEach(walk);
      else if (x && typeof x === "object")
        for (const [k, v] of Object.entries(x)) {
          if (WHOLE.test(k)) out.push(k);
          walk(v);
        }
      else if (typeof x === "string" && WHOLE.test(x)) out.push(x);
    };
    walk(JSON.parse(text));
  } else for (const m of text.matchAll(IN_TEXT)) out.push(m[0]);
  return out.filter(isKey);
}

// ---- the allowed set ----------------------------------------------------------------------------------------------
const sp2 = JSON.parse(fs.readFileSync(path.join(ROOT, "packages/core/test/fixtures/sp2/add-collateral.json"), "utf8")) as {
  landed: ({ signature: string; transactionBase64: string; loadedAddresses: Loaded } & Record<string, unknown>)[];
  simulated: { messageBase64: string }[];
};
const sp2Messages = [
  ...sp2.landed.map((l) => parseTransaction(b64ToBytes(l.transactionBase64), l.loadedAddresses).message),
  ...sp2.simulated.map((s) => parseMessage(b64ToBytes(s.messageBase64))),
];

const allowed = new Set<string>([...Object.keys(known.protocol), ...Object.keys(known.placeholders), ...Object.values(known.synthetic)]);
for (const root of [...Object.values(known.synthetic), ...Object.keys(known.placeholders)]) {
  for (const p of walletPositionPdas(root)) allowed.add(p.pubkey);
  for (const mint of [WSOL_MINT, USDC_MINT, USDT_MINT]) allowed.add(ataAddress(mint, root));
}
// Position-request PDA (from an allowed position and the instruction's counter) and its ATA.
for (const m of sp2Messages)
  for (const ix of m.instructions.filter((i) => i.programId === PERPS_PROGRAM_ID)) {
    const position = ix.accounts[4]?.pubkey;
    if (!position || !allowed.has(position)) continue;
    try {
      const req = positionRequestPda(position, decodeCreateIncreasePositionMarketRequest(ix.data).counter);
      allowed.add(req);
      allowed.add(ataAddress(ix.accounts[9].pubkey, req));
    } catch {
      // another Perps instruction: its accounts must then be allowed on their own
    }
  }
const short = (k: string) => `${k.slice(0, 4)}…${k.slice(-4)}`;

describe("no real wallet address in fixtures, tests, scripts or docs", () => {
  it("synthetic allowlist entries are exactly the keys test/synthetic.ts derives from their labels", () => {
    for (const [label, key] of Object.entries(known.synthetic)) expect(key, label).toBe(syntheticKey(label));
  });

  it("every address found is a protocol account, a placeholder, a synthetic key or derived from one", () => {
    const scanned = files();
    expect(scanned.some((f) => f.startsWith("test/fixtures/"))).toBe(true);
    expect(scanned.some((f) => f.startsWith("packages/core/test/fixtures/"))).toBe(true);
    const bad: string[] = [];
    for (const f of scanned) for (const k of addressesIn(f)) if (!allowed.has(k)) bad.push(`${f}: ${short(k)}`);
    expect(bad, `unknown addresses (replace wallets with test/synthetic.ts keys; list protocol accounts in ${ALLOWLIST})`).toEqual([]);
  });

  it("Jupiter fixtures: wallet-NN files, synthetic owners, the owner's PDAs, Position.owner bytes = owner", () => {
    const dir = path.join(ROOT, "packages/core/test/fixtures/jupiter");
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".json"))) {
      const m = /^(wallet-\d\d)(-empty)?\.json$/.exec(f);
      expect(m, f).not.toBeNull();
      const fx = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as { owner: string; accounts: Record<string, string | null> };
      if (m![2]) expect(fx.owner in known.placeholders, f).toBe(true);
      else expect(fx.owner, f).toBe(syntheticKey(`jupiter/${m![1]}`));
      expect(Object.keys(fx.accounts)).toEqual([...walletPositionPdas(fx.owner).map((p) => p.pubkey), ...Object.values(CUSTODIES)]);
      for (const v of Object.values(fx.accounts)) {
        if (!v) continue;
        const b = b64ToBytes(v);
        if (DISC.Position.every((x, i) => b[i] === x)) expect(decodePosition(b).owner, f).toBe(fx.owner);
      }
    }
  });

  it("GMTrade fixtures: Position.owner bytes are synthetic keys, the Market holds protocol accounts only, no address in the liquidations", () => {
    const fx = JSON.parse(fs.readFileSync(path.join(ROOT, "packages/core/test/fixtures/gmtrade/sol-usdc.json"), "utf8")) as { market: { pubkey: string; data: string }; positions: { label: string; pubkey: string; owner: string; data: string }[] };
    for (const p of fx.positions) {
      const d = decodeGmPosition(p.pubkey, b64ToBytes(p.data));
      expect(d.owner).toBe(syntheticKey(`gmtrade/owner-${p.label}`));
      expect(p.pubkey).toBe(syntheticKey(`gmtrade/position-${p.label}`));
      for (const k of [d.store, d.marketToken, d.collateralToken]) expect(allowed.has(k), short(k)).toBe(true);
    }
    const m = decodeGmMarket(fx.market.pubkey, b64ToBytes(fx.market.data));
    for (const k of [m.pubkey, m.store, m.marketToken, m.indexToken, m.longToken, m.shortToken]) expect(allowed.has(k), short(k)).toBe(true);
    expect(fs.readFileSync(path.join(ROOT, "packages/core/test/fixtures/gmtrade/liquidations.json"), "utf8")).not.toMatch(IN_TEXT);
  });

  it("sp2: every key inside the transaction / message bytes is allowed; landed txs are signed by synthetic signers, no slot", () => {
    const bad: string[] = [];
    const check = (k: string, where: string) => void (!allowed.has(k) && bad.push(`${where}: ${short(k)}`));
    sp2.landed.forEach((l, i) => {
      expect("slot" in l, `landed ${i}`).toBe(false);
      const raw = b64ToBytes(l.transactionBase64);
      const tx = VersionedTransaction.deserialize(raw);
      tx.message.staticAccountKeys.forEach((k) => check(k.toBase58(), `landed ${i}`));
      (tx.message.addressTableLookups ?? []).forEach((t) => check(t.accountKey.toBase58(), `landed ${i} lookup table`));
      const msg = raw.subarray(1 + 64 * tx.signatures.length);
      expect(l.signature).toBe(b58encode(tx.signatures[0]));
      tx.signatures.forEach((sig, j) => {
        const pub = tx.message.staticAccountKeys[j].toBytes();
        const key = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), pub]), format: "der", type: "spki" });
        expect(verify(null, msg, key, sig), `landed ${i} signature ${j}`).toBe(true);
        expect(Object.values(known.synthetic)).toContain(new PublicKey(pub).toBase58());
      });
    });
    sp2.simulated.forEach((s, i) => VersionedMessage.deserialize(b64ToBytes(s.messageBase64)).staticAccountKeys.forEach((k) => check(k.toBase58(), `simulated ${i}`)));
    expect(bad).toEqual([]);
  });

  it("no real Hyperliquid (EVM) account: every 0x + 40 hex in docs, tests and scripts is a synthetic pattern", () => {
    // Synthetic = one byte repeated 20 times ("0xa1a1…") or all zeros. Real accounts are passed on the command line only.
    const EVM = /(?<![0-9A-Za-z])0x[0-9a-fA-F]{40}(?![0-9A-Za-z])/g;
    const synthetic = (a: string) => /^0x([0-9a-fA-F]{2})\1{19}$/.test(a);
    const bad: string[] = [];
    for (const f of files()) for (const a of fs.readFileSync(path.join(ROOT, f), "utf8").match(EVM) ?? []) if (!synthetic(a)) bad.push(`${f}: ${a.slice(0, 8)}…`);
    expect(bad).toEqual([]);
  });
});

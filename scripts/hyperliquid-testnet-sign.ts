// Testnet check of the action signer (docs/hyperliquid-actions.md "Testnet evidence"). No real key, nothing on mainnet:
// a throwaway key is generated in memory, stands in for the wallet, and every action goes through the app's own path
// (build → guard.prepare → sign the shown typed data → guard.verifySigned → the exact body) to Hyperliquid TESTNET.
// The account does not exist on testnet, so each action must fail on business logic, and the error must name the
// throwaway address: Hyperliquid recovered exactly our signer from our hash. A tampered control (signature over a
// different amount) must name some other address.
//   npx tsx scripts/hyperliquid-testnet-sign.ts [--out <file.json>]
import fs from "node:fs";
import { addressOfKey, randomKey, signTyped, typedDataDigest, l1TypedData, actionHash, toHex } from "../lib/hyperliquid/act/sign";
import { addIsolatedMargin, asPackable, nextNonce, priceWire, reduceOrder, sizeWire, toPerpTransfer } from "../lib/hyperliquid/act/build";
import { prepare, verifySigned, type Intent } from "../lib/hyperliquid/act/guard";
import { approveAgent, approveTyped, checkApprove, oneTimeKey } from "../lib/hyperliquid/act/agent";
import { assetOf, parseExchange } from "../lib/hyperliquid/act/exchange";

const API = "https://api.hyperliquid-testnet.xyz";
const sigHex = (s: { r: string; s: string; v: number }) => `${s.r}${s.s.slice(2)}${s.v.toString(16)}`;

async function post(path: string, body: string) {
  const r = await fetch(`${API}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body });
  const text = await r.text();
  let raw: unknown = text;
  try {
    raw = JSON.parse(text);
  } catch {}
  return { status: r.status, raw };
}

async function main() {
  const out = process.argv.includes("--out") ? process.argv[process.argv.indexOf("--out") + 1] : null;
  const key = randomKey();
  const me = addressOfKey(key);
  const meta = (await post("/info", JSON.stringify({ type: "metaAndAssetCtxs" }))).raw as [unknown, { markPx: string }[]];
  const { index: btc, szDecimals } = assetOf(meta, "BTC");
  const mark = Number(meta[1][btc].markPx);
  const results: Record<string, unknown>[] = [];
  const run = async (name: string, intent: Intent, action: Parameters<typeof prepare>[1], l1: boolean, tamper = false) => {
    // A user-signed action carries its own nonce, which must equal the request's.
    const nonce = "nonce" in action ? action.nonce : nextNonce();
    const p = prepare(intent, action, { nonce, expiresAfter: l1 ? nonce + 90_000 : null, mainnet: false });
    // The "wallet": signs exactly the typed data shown (or, for the control, a different action).
    const typed = tamper ? l1TypedData(actionHash(asPackable({ ...(action as never as object), ntli: 2_000_000 } as never), nonce, null, nonce + 90_000), false) : p.typed;
    const sig = signTyped(typed, key);
    let body: string;
    try {
      body = verifySigned(p, sigHex(sig), me).body;
    } catch (e) {
      if (!tamper) throw e;
      // The app refuses it locally; send it anyway to show Hyperliquid recovers someone else.
      results.push({ name, guard: `refused locally: ${(e as Error).message}` });
      body = JSON.stringify({ action: p.action, nonce, signature: sig, vaultAddress: null, expiresAfter: nonce + 90_000 });
    }
    const r = await post("/exchange", body);
    const text = JSON.stringify(r.raw);
    const recovered = /0x[0-9a-f]{40}/.exec(text)?.[0] ?? null;
    results.push({ name, status: r.status, answer: r.raw, outcome: parseExchange(r.status, r.raw), recoveredIsOurs: recovered === me, digest: toHex(typedDataDigest(p.typed)) });
  };

  await run("updateIsolatedMargin (L1, expiresAfter)", { kind: "addIsolated", owner: me, asset: btc, margin: "isolated", usd: 1 }, addIsolatedMargin(btc, 1), true);
  const px = priceWire(mark * 0.99, szDecimals);
  const sz = sizeWire(0.001, szDecimals);
  await run("order: reduce-only IOC sell (L1)", { kind: "reduce", owner: me, asset: btc, positionSide: "long", positionSize: 1, mark, szDecimals, size: Number(sz), bound: 0.01 }, reduceOrder({ asset: btc, positionSide: "long", price: px, size: sz }), true);
  await run("usdClassTransfer spot→perp (user-signed, chain 0xa4b1)", { kind: "toPerp", owner: me, usd: 1, chainIdHex: "0xa4b1", mainnet: false }, toPerpTransfer(1, "0xa4b1", false, nextNonce()), false);
  await run("control: signature over a different amount", { kind: "addIsolated", owner: me, asset: btc, margin: "isolated", usd: 1 }, addIsolatedMargin(btc, 1), true, true);

  // One-time key (off in the app): the wallet approves a fresh key; the account does not exist, so it must fail on that.
  const agent = oneTimeKey();
  const n = nextNonce();
  const a = approveAgent(agent.address, "0xa4b1", false, n);
  checkApprove(a, agent.address, "0xa4b1", false);
  const as = signTyped(approveTyped(a), key);
  const ar = await post("/exchange", JSON.stringify({ action: a, nonce: n, signature: as }));
  results.push({ name: "approveAgent (one-time key, user-signed)", status: ar.status, answer: ar.raw, recoveredIsOurs: /0x[0-9a-f]{40}/.exec(JSON.stringify(ar.raw))?.[0] === me });

  const report = { at: new Date().toISOString(), api: API, throwaway: me, market: { coin: "BTC", asset: btc, szDecimals, mark }, results };
  console.log(JSON.stringify(report, null, 2));
  if (out) fs.writeFileSync(out, JSON.stringify(report, null, 2) + "\n");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

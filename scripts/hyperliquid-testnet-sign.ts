// Testnet check of the action signer (docs/hyperliquid-actions.md "Testnet evidence"). No real key, nothing on mainnet:
// a throwaway key is generated in memory, stands in for the wallet, and every action goes through the app's own path
// (build → guard.prepare → sign the shown typed data → guard.verifySigned → the exact body) to Hyperliquid TESTNET.
// The account does not exist on testnet, so each action must fail on business logic, and the error must name the
// throwaway address: Hyperliquid recovered exactly our signer from our hash. A tampered control (signature over a
// different amount) must name some other address.
//   npx tsx scripts/hyperliquid-testnet-sign.ts [--out <file.json>]
import fs from "node:fs";
import { addressOfKey, randomKey, signTyped, typedDataDigest, l1TypedData, actionHash, toHex } from "@kroklabs/core/hyperliquid/act/sign";
import { addIsolatedMargin, asPackable, nextNonce, priceWire, reduceOrder, sizeWire, toPerpTransfer } from "@kroklabs/core/hyperliquid/act/build";
import { prepare, verifySigned, type Intent } from "@kroklabs/core/hyperliquid/act/guard";
import { OneTimeKey, signL1 } from "@kroklabs/core/hyperliquid/act/agent";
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

  // One-time key, through the app's own signL1. The "wallet" behaves like MetaMask: it refuses chain 1337 and signs the
  // approval (chain 0xa4b1) with the throwaway user key.
  const recovered = (raw: unknown) => /0x[0-9a-f]{40}/.exec(JSON.stringify(raw))?.[0] ?? null;
  const wallet = async (json: string) => {
    const t = JSON.parse(json);
    if (t.domain.chainId === 1337) throw new Error('Provided chainId "1337" must match the active chainId "42161"');
    return sigHex(signTyped(t, key));
  };
  const deps = (send: (b: string) => Promise<ReturnType<typeof parseExchange>>) => ({ walletSign: wallet, chainId: async () => "0xa4b1", send, isChainMismatch: (e: unknown) => /must match the active chainId/.test(String((e as Error).message)) });
  const isoIntent: Intent = { kind: "addIsolated", owner: me, asset: btc, margin: "isolated", usd: 1 };
  {
    // (a) the real pair: approval POSTed to testnet. The account does not exist, so Hyperliquid refuses the approval
    // (naming the user it recovered) and signL1 stops before the key signs anything.
    const nonce = nextNonce();
    const p = prepare(isoIntent, addIsolatedMargin(btc, 1), { nonce, expiresAfter: nonce + 90_000, mainnet: false });
    const k = new OneTimeKey("0xa4b1", false, nextNonce());
    let approval: unknown = null;
    const err = await signL1(p, me, me, k, deps(async (b) => {
      const r = await post("/exchange", b);
      approval = r.raw;
      return parseExchange(r.status, r.raw);
    })).then(() => null, (e: Error) => e.message);
    results.push({ name: "one-time key (a): approveAgent sent by signL1", answer: approval, recoveredIsOurs: recovered(approval) === me, signL1: err, keyWiped: k.wiped, keyUsed: k.used });
  }
  {
    // (b) the action half: approval treated as accepted (nothing sent for it), the key signs the order once, and that
    // exact body goes to testnet. Hyperliquid must name the ONE-TIME KEY as the signer.
    const nonce = nextNonce();
    const p = prepare(isoIntent, addIsolatedMargin(btc, 1), { nonce, expiresAfter: nonce + 90_000, mainnet: false });
    const k = new OneTimeKey("0xa4b1", false, nextNonce());
    const r = await signL1(p, me, me, k, deps(async () => ({ k: "accepted" })));
    const sent = await post("/exchange", r.body);
    results.push({ name: "one-time key (b): action signed by the key, sent", via: r.via, answer: sent.raw, recoveredIsKey: recovered(sent.raw) === k.address.toLowerCase(), keyWiped: k.wiped, keyUsed: k.used });
  }

  const report = { at: new Date().toISOString(), api: API, throwaway: me, market: { coin: "BTC", asset: btc, szDecimals, mark }, results };
  console.log(JSON.stringify(report, null, 2));
  if (out) fs.writeFileSync(out, JSON.stringify(report, null, 2) + "\n");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

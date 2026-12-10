// Runs the per-wallet liquidation history (lib/liqHistory/wallet.ts) from Node, the same code the card runs, for
// wallets listed in a local JSON file (never committed): { "solana": ["…"], "evm": ["0x…"] }. Prints, per wallet, its
// position in the list (never the address), the events and what was covered, plus the calls it took.
// RPC: SOLANA_RPC_URL (never printed) or the public endpoint.
// Usage: npx tsx scripts/liq-history-check.ts --wallets ~/somewhere/wallets.json
import fs from "node:fs";
import { rpc } from "../lib/rpc/client";
import { rpcLendingIo } from "../lib/lending/io";
import { solanaHistory, hyperliquidHistory, type HistoryIo } from "../lib/liqHistory/wallet";
import { GMTRADE_INDEXER } from "../lib/liqHistory/gmtrade";
import { HL_INFO_URL } from "../lib/hyperliquid/api";
import { summarize, VENUE_NAME } from "../lib/liqHistory/types";

const arg = (k: string) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : undefined);
const file = arg("--wallets");
if (!file) throw new Error("--wallets <file> is required");
const W = JSON.parse(fs.readFileSync(file, "utf8")) as { solana?: string[]; evm?: string[] };
const url = process.env.SOLANA_RPC_URL?.trim() || "https://api.mainnet-beta.solana.com";
const calls: Record<string, number> = {};
const io: HistoryIo = {
  async rpc<T>(method: string, params: unknown[]) {
    calls[method] = (calls[method] ?? 0) + 1;
    return rpc<T>(method, params, { url, retries: 4 });
  },
  lending: (() => {
    const l = rpcLendingIo({ url, retries: 4 });
    return {
      ...l,
      gpa: (...a: Parameters<typeof l.gpa>) => ((calls.getProgramAccounts = (calls.getProgramAccounts ?? 0) + 1), l.gpa(...a)),
      gma: (...a: Parameters<typeof l.gma>) => ((calls.getMultipleAccounts = (calls.getMultipleAccounts ?? 0) + 1), l.gma(...a)),
    };
  })(),
  async gmtrade(body) {
    calls.gmtradeIndexer = (calls.gmtradeIndexer ?? 0) + 1;
    const r = await fetch(GMTRADE_INDEXER, { method: "POST", headers: { "content-type": "application/json" }, body });
    return r.json();
  },
  async hl(body) {
    calls[`hl:${body.type}`] = (calls[`hl:${body.type}`] ?? 0) + 1;
    const r = await fetch(HL_INFO_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return r.json();
  },
  nowSec: () => Math.floor(Date.now() / 1000),
};
const scrub = (s: string) => s.split(url).join("[rpc]");
const day = (t: number) => new Date(t * 1000).toISOString().slice(0, 16).replace("T", " ");
const usd = (x: number | null) => (x === null ? "—" : `$${x.toFixed(2)}`);

async function show(kind: string, i: number, run: () => Promise<Awaited<ReturnType<typeof solanaHistory>>>) {
  for (const k of Object.keys(calls)) delete calls[k];
  const t0 = Date.now();
  try {
    const r = await run();
    const s = summarize(r.events);
    console.log(`\n${kind} #${i + 1}: liquidated ${s.count}x, penalties ${usd(s.penaltyUsd)} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    for (const c of r.coverage)
      console.log(`  ${VENUE_NAME[c.venue].padEnd(13)} ${c.unavailable ? "n/a" : `checked ${c.checked} of ${c.listed}${c.partial ? " (partial)" : ""}${c.error ? ` · ${scrub(c.error)}` : ""}`}`);
    for (const e of r.events)
      console.log(`  ${day(e.time)}  ${VENUE_NAME[e.venue].padEnd(13)} ${(e.market + (e.side ? ` ${e.side}` : "")).padEnd(18)} size ${usd(e.sizeUsd).padStart(11)}  penalty ${usd(e.penaltyUsd).padStart(9)}  ${e.how}`);
    console.log(`  calls: ${JSON.stringify(calls)}`);
  } catch (e) {
    console.log(`\n${kind} #${i + 1}: failed: ${scrub(e instanceof Error ? e.message : String(e))}`);
  }
}

for (const [i, w] of (W.solana ?? []).entries()) await show("solana", i, () => solanaHistory(w, io));
for (const [i, w] of (W.evm ?? []).entries()) await show("evm", i, () => hyperliquidHistory(w.toLowerCase(), io));

// Dry run of the Telegram alert worker (docs/alerts.md): the production adapters (upstashStore, telegramSender, the
// network-fee check on rpc()) over a fake fetch, so nothing leaves this machine: Redis commands, Telegram messages and
// RPC calls are recorded, not sent. Positions are synthetic (synthetic wallets, made-up liquidation prices); the SOL
// path is the recorded 12-04 drop (Binance SOLUSDT 5-min opens, 17:00–21:00Z, secondary source), one check per 5 min.
//
//   npx tsx scripts/alerts-dry-run.ts
import { handleUpdate, runAlerts, telegramSender, upstashStore } from "../lib/alerts/telegram";
import { rpcBusyCheck } from "../lib/alerts/congestion";
import type { Watched } from "../lib/alerts/crossing";
import { syntheticKey } from "../test/synthetic";

const SOL = [
  64.27, 64.27, 64.32, 64.58, 64.65, 64.55, 64.39, 64.52, 64.07, 64.17, 63.93, 63.89, 63.93, 63.56, 63.5, 63.34, 63.06, 63.48, 63.27, 63.08, 63.23, 62.94, 63.14,
  62.57, 62.45, 62.58, 62.97, 63.21, 63.11, 62.77, 62.84, 62.96, 62.76, 62.72, 62.46, 62.4, 62.13, 61.6, 61.72, 61.92, 61.31, 61.04, 60.66, 61.75, 61.85, 61.44,
  61.6, 61.65, 62.31,
];
const T0 = Date.UTC(2026, 11, 4, 17, 0);
const A = syntheticKey("alerts/dry-run-wallet-a");
const B = syntheticKey("alerts/dry-run-wallet-b");
const pos = (k: string) => syntheticKey(`alerts/dry-run-${k}`);

// ---- fake Upstash (REST: POST [cmd, ...args]) ---------------------------------------------------------------------
const kv = new Map<string, string>(), sets = new Map<string, Set<string>>();
let redisCmds = 0;
function redis(cmd: (string | number)[]): unknown {
  redisCmds++;
  const [c, k, v, ...rest] = cmd.map(String);
  switch (c) {
    case "GET": return kv.get(k) ?? null;
    case "SET": {
      if (rest.includes("NX") && kv.has(k)) return null;
      kv.set(k, v);
      return "OK";
    }
    case "DEL": return Number(kv.delete(k));
    case "SADD": return (sets.get(k) ?? sets.set(k, new Set()).get(k)!).add(v), 1;
    case "SREM": return Number(sets.get(k)?.delete(v) ?? 0);
    case "SMEMBERS": return [...(sets.get(k) ?? [])];
  }
  throw new Error(`unexpected redis ${c}`);
}

// ---- fake fetch: Redis, Telegram, RPC --------------------------------------------------------------------------------
const messages: { at: string; chat: string; text: string }[] = [];
let rpcCalls = 0;
let i = 0; // current check
const fakeFetch = (async (url: string, init: RequestInit) => {
  const body = JSON.parse(String(init.body));
  if (url === "https://redis.invalid") return Response.json({ result: redis(body) });
  if (url.startsWith("https://api.telegram.org/")) {
    if ("parse_mode" in body) throw new Error("parse_mode must stay off");
    messages.push({ at: clock(i), chat: body.chat_id, text: body.text });
    return Response.json({ ok: true });
  }
  if (url === "https://rpc.invalid") {
    rpcCalls++;
    // Synthetic fee market: busy (floor 80k µlamports/CU in 60 % of slots) when SOL fell > 0.5 % in the last 5 min.
    const busy = i > 0 && SOL[i] < SOL[i - 1] * 0.995;
    return Response.json({ jsonrpc: "2.0", id: 1, result: Array.from({ length: 150 }, (_, s) => ({ slot: s, prioritizationFee: busy && s % 5 < 3 ? 80_000 : 0 })) });
  }
  throw new Error(`unexpected fetch ${url}`);
}) as typeof fetch;
globalThis.fetch = fakeFetch;
process.env.SOLANA_RPC_URL = "https://rpc.invalid";

const clock = (k: number) => new Date(T0 + k * 5 * 60_000).toISOString().slice(11, 16) + "Z";
const sol = (k: string, label: string, liq: number, p: number): Watched => ({ id: k, label, distance: (p - liq) / p, metric: "sol", price: { asset: "SOL", mark: p, liq } });
const perp = (k: string, label: string, liq: number, p: number, side: "long" | "short"): Watched => ({ id: k, label, distance: side === "long" ? (p - liq) / p : (liq - p) / p, price: { asset: "SOL", mark: p, liq } });
const read = async (w: string): Promise<Watched[]> => {
  const p = SOL[i];
  return w === A
    ? [
        sol(`kamino:${pos("kamino")}`, "Kamino SOL / USDC", 57.6, p),
        sol(`marginfi:${pos("marginfi")}`, "marginfi SOL / USDT", 58.9, p),
        perp(`jup:${pos("jup")}`, "Jupiter SOL long", 59.8, p, "long"),
        sol(`jlend:${pos("jlend")}`, "Jupiter Lend SOL / USDC", 54.0, p),
      ]
    : [perp("phx:0:SOL-PERP", "Phoenix SOL short", 65.6, p, "short")];
};

async function main() {
  const store = upstashStore("https://redis.invalid", "t", fakeFetch);
  const send = telegramSender("TOKEN", fakeFetch);
  const reply = async () => {};
  await handleUpdate({ message: { chat: { id: 101 }, text: `/start ${A}_a` } }, { store, send: reply });
  await handleUpdate({ message: { chat: { id: 202 }, text: `/start ${B}_a` } }, { store, send: reply });
  await handleUpdate({ message: { chat: { id: 202 }, text: "/threshold 4" } }, { store, send: reply });
  const busy = rpcBusyCheck();
  const perRun: number[] = [];
  for (i = 0; i < SOL.length; i++) {
    const before = redisCmds;
    const r = await runAlerts({ store, send, read, busy: busy.check, site: "https://kroklabs.com", now: () => T0 + i * 5 * 60_000 });
    perRun.push(redisCmds - before);
    if (r.errors) console.error(`check ${clock(i)}: ${r.errors} errors`);
  }
  for (const m of messages) console.log(`--- ${m.at} chat ${m.chat} (SOL ${SOL[(Date.parse(`2026-12-04T${m.at.slice(0, 5)}:00Z`) - T0) / 300_000]})\n${m.text}\n`);
  const sorted = [...perRun].sort((a, b) => a - b);
  console.log(`checks ${SOL.length}, messages ${messages.length}, Redis commands per run min ${sorted[0]} / median ${sorted[sorted.length >> 1]} / max ${sorted.at(-1)}, fee RPC calls ${rpcCalls} (${busy.calls.fees})`);
}
main();

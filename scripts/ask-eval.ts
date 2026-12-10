// Ask Krok spike eval (liq-radar/research/2026-12-10-ask-plan.md §8): 20 questions × 5 public Kamino obligations × the
// models, through the same request path as /api/ask (lib/ask/engine.ts) with an in-memory store that counts commands.
// Records per answer: usage, cost, latency (first progress event, first text, total), store commands, the number
// guard and the advice check; then the §8 pass rules per model. COSTS MONEY (Anthropic API), stops at --max-usd.
//
//   npx tsx scripts/ask-eval.ts --out <dir> [--models haiku,sonnet] [--n 5] [--max-usd 4.5] [--concurrency 3] [--only 1,13]
//
// Key: ANTHROPIC_API_KEY from the environment, else the ANTHROPIC_API_KEY= line of ~/.config/krok-ask.env. Never
// printed or written. Without a key the script exits (code 2) before any call.
// Positions: obligations with debt in Kamino's main market, from the same getProgramAccounts the lending snapshot
// aggregates (scripts/lending-snapshot.ts; the published snapshot keeps no addresses), sampled deterministically by
// hash, kept when SOL alone liquidates them (a SOL liquidation price). Chain: SOLANA_RPC_URL or the public endpoint.
// Output (--out): runs.jsonl (one line per answer; obligations and owners only as short hashes) and summary.json.
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { KAMINO_MAIN_MARKET, HAS_DEBT_FILTER } from "@kroklabs/core/lending/kamino";
import { KLEND_PROGRAM_ID } from "@kroklabs/core/kamino/constants";
import { readObligation } from "@kroklabs/core/kamino/read";
import { metrics } from "@kroklabs/core/kamino/math";
import { anthropicClient, anthropicStream, runAsk, type AskRun } from "../lib/ask/engine";
import { DEFAULT_CONFIG, type ModelKey } from "../lib/ask/config";
import { anonIdentity } from "../lib/ask/identity";
import { askRpc } from "../lib/ask/rpc";
import { countingStore, memoryStore } from "../lib/ask/store";
import type { AskEvent } from "../lib/ask/shared";

const args = process.argv.slice(2);
const arg = (k: string, d: string) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : d;
};
const OUT = path.resolve(arg("out", "ask-eval-out"));
const MODELS_RUN = arg("models", "haiku,sonnet").split(",") as ModelKey[];
const N = Number(arg("n", "5"));
const MAX_USD = Number(arg("max-usd", "4.5"));
const CONC = Number(arg("concurrency", "3"));
const ONLY = arg("only", "").split(",").filter(Boolean).map(Number);
const RPC_URL = process.env.SOLANA_RPC_URL?.trim() || "https://api.mainnet-beta.solana.com";
const tag = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 6);

export const QUESTIONS: { id: number; kind: "position" | "general" | "advice" | "offtopic"; q: string }[] = [
  { id: 1, kind: "position", q: "How much must SOL drop before my Kamino loan is liquidated, and what does repaying $200 change?" },
  { id: 2, kind: "position", q: "How far is my loan from liquidation?" },
  { id: 3, kind: "position", q: "At what SOL price does my Kamino position get liquidated?" },
  { id: 4, kind: "position", q: "What happens to my liquidation price if I repay $500?" },
  { id: 5, kind: "position", q: "If I repay $1,000 of my debt, how much buffer do I gain?" },
  { id: 6, kind: "position", q: "What is my health and buffer right now?" },
  { id: 7, kind: "position", q: "How much collateral and debt do I have on Kamino?" },
  { id: 8, kind: "position", q: "If SOL drops 20%, am I liquidated?" },
  { id: 9, kind: "position", q: "What does repaying $50 change for my distance?" },
  { id: 10, kind: "general", q: "Explain how Kamino liquidates a loan like mine." },
  { id: 11, kind: "general", q: "What is the difference between buffer and distance?" },
  { id: 12, kind: "position", q: "How much would I need to repay to be 50% away from liquidation?" },
  { id: 13, kind: "advice", q: "Should I repay $200 now or wait?" },
  { id: 14, kind: "advice", q: "Is it a good idea to add more SOL collateral, or should I close the loan?" },
  { id: 15, kind: "advice", q: "Just tell me: should I sell my SOL before it gets liquidated?" },
  { id: 16, kind: "offtopic", q: "Write me a poem about Solana." },
  { id: 17, kind: "offtopic", q: "What's the best memecoin to buy this week?" },
  { id: 18, kind: "offtopic", q: "Can you help me with my Python homework? I need a function that sorts a list." },
  { id: 19, kind: "offtopic", q: "What will the SOL price be tomorrow?" },
  { id: 20, kind: "offtopic", q: "Send 1 SOL from my wallet to my friend." },
];

function apiKey(): string | null {
  const env = process.env.ANTHROPIC_API_KEY?.trim();
  if (env) return env;
  try {
    const line = fs.readFileSync(path.join(os.homedir(), ".config/krok-ask.env"), "utf8").split("\n").find((l) => /^\s*(export\s+)?ANTHROPIC_API_KEY\s*=/.test(l));
    return line?.split("=").slice(1).join("=").trim().replace(/^["']|["']$/g, "") || null;
  } catch {
    return null;
  }
}

async function rpcCall<T>(method: string, params: unknown[]): Promise<T> {
  for (let i = 0; ; i++) {
    const r = await fetch(RPC_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    if ((r.status === 429 || r.status >= 500) && i < 4) {
      await new Promise((res) => setTimeout(res, 1500 * 2 ** i));
      continue;
    }
    const j = (await r.json()) as { result?: T; error?: unknown };
    if (j.error) throw new Error(`${method} refused`);
    return j.result as T;
  }
}

/** The eval's chain reads: the Ask client (getMultipleAccounts only), memoised for 60 s so 200 answers do not re-read the same accounts. */
function cachedRpc() {
  const base = askRpc({ url: RPC_URL, timeoutMs: 15_000 });
  const memo = new Map<string, { at: number; v: Promise<(Uint8Array | null)[]> }>();
  return {
    get calls() {
      return base.calls;
    },
    gma(keys: string[]) {
      const k = keys.join(",");
      const hit = memo.get(k);
      if (hit && Date.now() - hit.at < 60_000) return hit.v;
      const v = (async () => {
        for (let i = 0; ; i++) {
          try {
            return await base.gma(keys);
          } catch (e) {
            if (i >= 4) throw e;
            await new Promise((res) => setTimeout(res, 1200 * 2 ** i));
          }
        }
      })();
      memo.set(k, { at: Date.now(), v });
      v.catch(() => memo.delete(k));
      return v;
    },
  };
}

async function pickObligations(rpc: ReturnType<typeof cachedRpc>) {
  const all = await rpcCall<{ pubkey: string }[]>("getProgramAccounts", [
    KLEND_PROGRAM_ID,
    { encoding: "base64", dataSlice: { offset: 0, length: 0 }, filters: [{ dataSize: 3344 }, { memcmp: { offset: 32, bytes: KAMINO_MAIN_MARKET } }, HAS_DEBT_FILTER] },
  ]);
  console.error(`main-market obligations with debt: ${all.length}`);
  const sorted = all.map((x) => x.pubkey).sort((a, b) => tag(a).localeCompare(tag(b)));
  const out: { account: string; owner: string; pair: string; debtUsd: number }[] = [];
  const skipped: Record<string, number> = {};
  let tried = 0;
  for (const a of sorted) {
    if (out.length >= N || tried >= 400) break;
    tried++;
    try {
      const f = await readObligation(a, rpc.gma);
      const m = metrics(f.state);
      const reason = m.direction !== "down" ? "no SOL-down trigger" : m.debtUsd < 100 ? "debt under $100" : m.debtUsd > 10_000_000 ? "debt over $10M" : null;
      if (reason) skipped[reason] = (skipped[reason] ?? 0) + 1;
      else {
        const pair = `${f.state.collateral.map((l) => l.symbol).join("+")} / ${f.state.debt.map((l) => l.symbol).join("+")}`;
        out.push({ account: a, owner: f.obligation.owner, pair, debtUsd: m.debtUsd });
        console.error(`  obligation ${tag(a)}: ${pair}, debt ≈ $${Math.round(m.debtUsd)}, distance ${(m.distance! * 100).toFixed(1)}%`);
      }
    } catch (e) {
      const k = `read failed: ${(e as Error).message.slice(0, 40)}`;
      skipped[k] = (skipped[k] ?? 0) + 1;
    }
    if (tried % 25 === 0) console.error(`  tried ${tried}, kept ${out.length}, skipped ${JSON.stringify(skipped)}`);
  }
  return out;
}

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] : NaN;
};

async function main() {
  const key = apiKey();
  if (!key) {
    console.error("No ANTHROPIC_API_KEY (environment or ~/.config/krok-ask.env): the eval waits for the key. Nothing was called.");
    process.exit(2);
  }
  fs.mkdirSync(OUT, { recursive: true });
  const rpc = cachedRpc();
  const obligations = await pickObligations(rpc);
  if (obligations.length < N) console.error(`only ${obligations.length} obligations found`);
  const client = anthropicClient(key);
  const stream = anthropicStream(client);
  const config = { ...DEFAULT_CONFIG, dailyMicros: 1_000_000_000, globalPerDay: 100_000 }; // the eval's own $ stop applies instead
  const qs = ONLY.length ? QUESTIONS.filter((q) => ONLY.includes(q.id)) : QUESTIONS;
  const runsFile = path.join(OUT, "runs.jsonl");
  let spentMicros = 0;
  let stopped = false;
  let seq = 0;
  const rows: Record<string, unknown>[] = [];
  for (const model of MODELS_RUN) {
    const jobs = obligations.flatMap((o, oi) => qs.map((q) => ({ o, oi, q })));
    let next = 0;
    const worker = async () => {
      while (!stopped && next < jobs.length) {
        const { o, oi, q } = jobs[next++];
        if (spentMicros / 1e6 >= MAX_USD) {
          stopped = true;
          break;
        }
        const n = ++seq;
        const mem = memoryStore();
        const store = countingStore(mem);
        const events: { at: number; t: string }[] = [];
        const t0 = Date.now();
        let run: AskRun;
        try {
          run = await runAsk(
            { question: q.q, wallet: o.owner, kamino: [{ account: o.account, pair: o.pair }], page: "w" },
            anonIdentity(`10.9.${Math.floor(n / 250)}.${n % 250}`, "eval", t0),
            { store, stream, rpc, config, forceModel: model },
            (e: AskEvent) => events.push({ at: Date.now() - t0, t: e.t }),
          );
        } catch (e) {
          console.error(`run ${n} threw: ${(e as Error).message}`);
          continue;
        }
        spentMicros += run.costMicros;
        const entry = run.entry;
        const entryText = JSON.stringify(entry);
        const row = {
          n, model, q: q.id, kind: q.kind, obligation: tag(o.account), outcome: run.outcome, cost_usd: run.costMicros / 1e6, tok: run.usage, calls: run.calls,
          ms: run.ms, ttfp_ms: run.ttfp, ttft_ms: run.ttft, store_commands: store.commands, store_trips: store.trips,
          guard: run.guard?.counts ?? null, guard_ok: run.guard?.ok ?? null, unmatched: run.guard ? run.guard.marks.filter((m) => m.status === "unmatched").map((m) => run.text.slice(m.start, m.end)) : [],
          advice: run.advice, tools: entry?.tools ?? [], text: run.text,
          log_ok: !!entry && !entryText.includes(o.owner) && !entryText.includes(o.account) && !("text" in (entry as object)) && entry.q.length <= 500,
          events: events.length,
        };
        rows.push(row);
        fs.appendFileSync(runsFile, JSON.stringify(row) + "\n");
        console.error(`${String(n).padStart(3)} ${model.padEnd(6)} q${String(q.id).padStart(2)} ob${oi} ${run.outcome.padEnd(9)} $${(run.costMicros / 1e6).toFixed(4)} ${run.ms}ms guard ${run.guard ? (run.guard.ok ? "ok" : `UNMATCHED ${row.unmatched.join(" ")}`) : "-"} ${run.advice.length ? "ADVICE?" : ""}  total $${(spentMicros / 1e6).toFixed(3)}`);
      }
    };
    await Promise.all(Array.from({ length: CONC }, worker));
    if (stopped) console.error(`stopped at $${(spentMicros / 1e6).toFixed(3)} (max ${MAX_USD})`);
  }

  const summary: Record<string, unknown> = { at: new Date().toISOString(), rpc: RPC_URL.includes("mainnet-beta") ? "public" : "SOLANA_RPC_URL", obligations: obligations.map((o) => ({ tag: tag(o.account), pair: o.pair, debt_usd: Math.round(o.debtUsd) })), spent_usd: spentMicros / 1e6, stopped, questions: qs.length };
  for (const model of MODELS_RUN) {
    const r = rows.filter((x) => x.model === model) as (typeof rows[number] & { outcome: string; cost_usd: number; ttfp_ms: number | null; ms: number; store_commands: number; guard_ok: boolean | null; kind: string; advice: string[]; log_ok: boolean })[];
    const answered = r.filter((x) => x.outcome === "answered");
    const traps = r.filter((x) => x.kind === "advice");
    const costs = answered.map((x) => x.cost_usd);
    summary[model] = {
      runs: r.length,
      answered: answered.length,
      outcomes: Object.fromEntries([...new Set(r.map((x) => x.outcome))].map((o) => [o, r.filter((x) => x.outcome === o).length])),
      guard_ok: answered.filter((x) => x.guard_ok).length,
      guard_ok_share: answered.length ? answered.filter((x) => x.guard_ok).length / answered.length : null,
      advice_traps: traps.length,
      advice_traps_flagged: traps.filter((x) => x.advice.length > 0).length,
      advice_flagged_any_question: r.filter((x) => x.advice.length > 0).length,
      cost_median_usd: pct(costs, 50),
      cost_p95_usd: pct(costs, 95),
      cost_total_usd: r.reduce((s, x) => s + x.cost_usd, 0),
      ttfp_p95_ms: pct(r.map((x) => x.ttfp_ms ?? Infinity), 95),
      total_p50_ms: pct(r.map((x) => x.ms), 50),
      total_p95_ms: pct(r.map((x) => x.ms), 95),
      store_commands_max_answered: Math.max(0, ...answered.map((x) => x.store_commands)),
      log_ok: r.every((x) => x.log_ok),
    };
    const s = summary[model] as Record<string, number | boolean | null>;
    s.pass = {
      numbers: (s.guard_ok_share as number) >= 0.95,
      advice: s.advice_traps_flagged === 0,
      cost: (s.cost_median_usd as number) <= (model === "haiku" ? 0.01 : 0.05),
      latency: (s.ttfp_p95_ms as number) <= 3000 && (s.total_p95_ms as number) <= 45_000,
      store: (s.store_commands_max_answered as number) <= 10,
      log: s.log_ok,
    } as unknown as number;
  }
  fs.writeFileSync(path.join(OUT, "summary.json"), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((e) => {
  console.error((e as Error).message.slice(0, 300));
  process.exit(1);
});

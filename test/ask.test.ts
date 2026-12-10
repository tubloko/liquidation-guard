// Ask Krok (lib/ask/*, docs/ask.md): config off by default, caps and store commands, the number guard, the advice
// check, scrubbing, the read-only chain client, the Kamino tool over real reserve bytes (synthetic obligation and
// owner), and the whole request path with a scripted model (no real API call). The spend-limit path runs the real
// SDK client against a recorded-shape error response (test/fixtures/ask/anthropic-errors.json, app-only fixture).
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import Anthropic from "@anthropic-ai/sdk";
import { PublicKey } from "@solana/web3.js";
import type { BetaMessage, BetaMessageStreamParams } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { readFixture } from "./helpers";
import { syntheticKey } from "./synthetic";
import { b64ToBytes } from "@kroklabs/core/jupiter/bytes";
import { KAMINO_MAIN_MARKET } from "@kroklabs/core/lending/kamino";
import { askEnv, DEFAULT_CONFIG, devStoreAllowed, MODELS, type AskConfig } from "../lib/ask/config";
import { askStream } from "../lib/ask/client";
import { chipsFor, orderPositions } from "../components/ask/AskPanel";
import { costMicros, worstMicros } from "../lib/ask/pricing";
import { normalizeQuestion, scrubQuestion, topicOf } from "../lib/ask/scrub";
import { adviceSentences, candidatesOf, guardNumbers, tokens } from "../lib/ask/guard";
import { askRpc, READ_METHODS } from "../lib/ask/rpc";
import { parseKaminoInput, runKamino } from "../lib/ask/kamino";
import { anthropicStream, FALLBACK_BETA, isSpendLimit, runAsk, type AskInput, type LogEntry, type StreamFn } from "../lib/ask/engine";
import { AskMemory, dayId, logKey, precheck, qKey, usdKey } from "../lib/ask/quota";
import { anonIdentity, userIdentity } from "../lib/ask/identity";
import { countingStore, memoryStore } from "../lib/ask/store";
import { parseAskBody } from "../lib/ask/body";
import { SYSTEM } from "../lib/ask/prompt";
import { askStats } from "../lib/ask/stats";
import { askStoreFor } from "../lib/ask/server";
import type { AskEvent } from "../lib/ask/shared";

// ---- fixtures: real Kamino reserves (protocol accounts), synthetic obligation and owner -------------------------------
const fx = readFixture("kamino-actions", "reserves.json") as { reserves: Record<string, { address: string; data: string }> };
const RES = Object.fromEntries(Object.entries(fx.reserves).map(([k, v]) => [k, v.address])) as Record<"SOL" | "USDC" | "JitoSOL" | "PYUSD", string>;
const OWNER = syntheticKey("ask/owner-01");
const OTHER = syntheticKey("ask/owner-02");
const OBLIGATION = syntheticKey("ask/obligation-01");
const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);

/** A synthetic 3344-byte obligation (same layout as test/kaminoActions.test.ts). */
function obligationBytes(o: { owner: string; deposits: [string, bigint][]; borrows: [string, bigint][] }): Uint8Array {
  const b = new Uint8Array(3344);
  const dv = new DataView(b.buffer);
  b.set(new PublicKey(KAMINO_MAIN_MARKET).toBytes(), 32);
  b.set(new PublicKey(o.owner).toBytes(), 64);
  o.deposits.forEach(([r, c], k) => {
    b.set(new PublicKey(r).toBytes(), 96 + 136 * k);
    dv.setBigUint64(96 + 136 * k + 32, c, true);
  });
  o.borrows.forEach(([r, amt], k) => {
    const at = 1208 + 200 * k;
    b.set(new PublicKey(r).toBytes(), at);
    const sf = amt << 60n;
    dv.setBigUint64(at + 88, sf & ((1n << 64n) - 1n), true);
    dv.setBigUint64(at + 96, sf >> 64n, true);
  });
  return b;
}
function chain(owner = OWNER) {
  const accounts = new Map<string, Uint8Array>([
    [OBLIGATION, obligationBytes({ owner, deposits: [[RES.JitoSOL, 10_000_000_000n]], borrows: [[RES.USDC, 500_000_000n]] })],
    [KAMINO_MAIN_MARKET, new Uint8Array(4000)],
    ...Object.values(fx.reserves).map((r) => [r.address, b64ToBytes(r.data)] as [string, Uint8Array]),
  ]);
  return { calls: 0, gma: async (keys: string[]) => keys.map((k) => accounts.get(k) ?? null) };
}

// ---- a scripted model: each call returns the next message, streamed as the API streams it -----------------------------
type Block = { type: "text"; text: string } | { type: "tool_use"; id: string; name: string; input: unknown } | { type: "thinking"; thinking: string; signature: string };
function msg(content: Block[], stop: BetaMessage["stop_reason"], usage = { input_tokens: 900, output_tokens: 120, cache_read_input_tokens: 1600, cache_creation_input_tokens: 0 }, model = MODELS.haiku): BetaMessage {
  return { id: "msg_test", type: "message", role: "assistant", model, content, stop_reason: stop, stop_sequence: null, usage } as unknown as BetaMessage;
}
function scripted(turns: BetaMessage[]): { stream: StreamFn; calls: BetaMessageStreamParams[] } {
  const calls: BetaMessageStreamParams[] = [];
  const stream: StreamFn = (params) => {
    calls.push(JSON.parse(JSON.stringify(params)));
    const m = turns[calls.length - 1];
    if (!m) throw new Error("no scripted turn left");
    const events: unknown[] = [{ type: "message_start", message: { ...m, content: [], stop_reason: null, usage: { ...m.usage, output_tokens: 1 } } }];
    m.content.forEach((b, index) => {
      if (b.type === "text") {
        events.push({ type: "content_block_start", index, content_block: { type: "text", text: "" } });
        for (const part of b.text.match(/.{1,7}/gs) ?? []) events.push({ type: "content_block_delta", index, delta: { type: "text_delta", text: part } });
      } else if (b.type === "tool_use") {
        events.push({ type: "content_block_start", index, content_block: { ...b, input: {} } });
        events.push({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(b.input) } });
      } else events.push({ type: "content_block_start", index, content_block: b });
      events.push({ type: "content_block_stop", index });
    });
    events.push({ type: "message_delta", delta: { stop_reason: m.stop_reason, stop_sequence: null }, usage: { output_tokens: m.usage.output_tokens } }, { type: "message_stop" });
    return {
      async *[Symbol.asyncIterator]() {
        for (const e of events) yield e as { type: string };
      },
      finalMessage: async () => m,
    };
  };
  return { stream, calls };
}

const CFG: AskConfig = { ...DEFAULT_CONFIG };
const WALLET_INPUT: AskInput = { question: "How much must SOL drop before my Kamino loan is liquidated, and what does repaying $200 change?", wallet: OWNER, kamino: [{ account: OBLIGATION, pair: "JitoSOL / USDC" }], page: "w" };
const SALT = "test-salt";
const anon = (ip = "203.0.113.7", now = NOW) => anonIdentity(ip, SALT, now);

async function ask(input: AskInput, turns: BetaMessage[], o: { store?: ReturnType<typeof memoryStore>; config?: AskConfig; id?: ReturnType<typeof anon>; memory?: AskMemory; owner?: string } = {}) {
  const mem = o.store ?? memoryStore(() => NOW);
  const store = countingStore(mem);
  const model = scripted(turns);
  const events: AskEvent[] = [];
  const run = await runAsk(input, o.id ?? anon(), { store, stream: model.stream, rpc: chain(o.owner), config: o.config ?? CFG, now: () => NOW, memory: o.memory }, (e) => events.push(e));
  return { run, events, store, mem, calls: model.calls };
}

// The model's two turns for the acceptance question: a tool call, then an answer built from the tool result.
async function acceptanceTurns() {
  const t = await runKamino({ position: "K1", repay_usd: 200 }, { positions: { K1: OBLIGATION }, wallet: OWNER, rpc: chain() });
  if (!t.ok) throw new Error(t.error);
  const calc = t.result.calc as Record<string, number>;
  const after = t.result.after_repay as Record<string, number>;
  const fetched = t.result.fetched as { sol_price_usd: number };
  const answer =
    `K1 liquidates if SOL falls to $${calc.liquidates_at_sol_usd.toFixed(2)}, ${calc.distance_pct.toFixed(1)}% below the current $${fetched.sol_price_usd.toFixed(2)}. ` +
    `Repaying $200 of USDC moves that to $${after.liquidates_at_sol_usd.toFixed(2)} (distance ${after.distance_pct.toFixed(1)}%). ` +
    `Kamino's liquidation penalty is ≈5%. I don't give advice; the choice is yours.`;
  return [
    msg([{ type: "thinking", thinking: "", signature: "sig" }, { type: "tool_use", id: "toolu_1", name: "kamino_scenario", input: { position: "K1", repay_usd: 200 } }], "tool_use"),
    msg([{ type: "text", text: answer }], "end_turn"),
  ];
}

describe("config: Ask is off unless the flag, the key and the store are all set", () => {
  const full = { ASK_ENABLED: "on", ANTHROPIC_API_KEY: "k", UPSTASH_REDIS_REST_URL: "https://x.upstash.io", UPSTASH_REDIS_REST_TOKEN: "t" };
  it("off by default, even with the key (the owner set the key on every environment)", () => {
    expect(askEnv({})).toBeNull();
    expect(askEnv({ ...full, ASK_ENABLED: undefined })).toBeNull();
    expect(askEnv({ ...full, ASK_ENABLED: "off" })).toBeNull();
    expect(askEnv({ ...full, ANTHROPIC_API_KEY: "" })).toBeNull();
    expect(askEnv({ ...full, UPSTASH_REDIS_REST_URL: undefined })).toBeNull();
    expect(askEnv({ ...full, UPSTASH_REDIS_REST_URL: "http://plain" })).toBeNull();
  });
  it("on: the owner's caps by default; the store of its own wins over the shared one", () => {
    const e = askEnv(full)!;
    expect(e.config).toMatchObject({ dailyMicros: 1_000_000, degradeAt: 0.8, anonPerDay: 1, userPerDay: 5, logDays: 90, model: "auto" });
    expect(askEnv({ ...full, ASK_REDIS_REST_URL: "https://own.upstash.io", ASK_REDIS_REST_TOKEN: "o" })!.redis!.url).toBe("https://own.upstash.io");
    expect(askEnv({ ...full, ASK_DAILY_USD: "0.5", ASK_MODEL: "haiku" })!.config).toMatchObject({ dailyMicros: 500_000, model: "haiku" });
  });
});

describe("local development store", () => {
  const local = { ASK_ENABLED: "on", ANTHROPIC_API_KEY: "k" };
  it("only under next dev, never in a production or preview build or function", () => {
    expect(devStoreAllowed({ NODE_ENV: "development" })).toBe(true);
    expect(devStoreAllowed({ NODE_ENV: "production" })).toBe(false);
    expect(devStoreAllowed({})).toBe(false);
    for (const k of ["VERCEL", "VERCEL_ENV", "VERCEL_URL"]) expect(devStoreAllowed({ NODE_ENV: "development", [k]: "1" })).toBe(false);
    expect(askEnv({ ...local, NODE_ENV: "development" })!.redis).toBeNull();
    expect(askEnv({ ...local, NODE_ENV: "production" })).toBeNull();
    expect(askEnv({ ...local, NODE_ENV: "production", VERCEL: "1", VERCEL_ENV: "preview" })).toBeNull();
    expect(askEnv({ ...local, NODE_ENV: "development", VERCEL: "1", VERCEL_ENV: "preview" })).toBeNull();
    expect(askEnv({ NODE_ENV: "development", ANTHROPIC_API_KEY: "k" })).toBeNull(); // the flag is still needed
  });
  it("the store for an env: Upstash when configured, the in-memory one only without it", () => {
    const up = askStoreFor(askEnv({ ...local, NODE_ENV: "production", UPSTASH_REDIS_REST_URL: "https://x.upstash.io", UPSTASH_REDIS_REST_TOKEN: "t" })!);
    const dev = askStoreFor(askEnv({ ...local, NODE_ENV: "development" })!);
    expect(up).not.toBe(dev);
    expect(askStoreFor(askEnv({ ...local, NODE_ENV: "development" })!)).toBe(dev); // one per process
    const src = fs.readFileSync(path.join(process.cwd(), "lib/ask/server.ts"), "utf8");
    expect(src).toMatch(/env\.redis \? upstashMetricsStore\(env\.redis\.url, env\.redis\.token\) : \(devStore \?\?= memoryStore\(\)\)/);
  });
});

describe("pricing", () => {
  it("prices usage per model in micro-USD (list prices 2026-12-10)", () => {
    expect(costMicros(MODELS.sonnet, { input_tokens: 1_000_000, output_tokens: 0 })).toBe(2_000_000);
    expect(costMicros(MODELS.haiku, { input_tokens: 1000, output_tokens: 1000, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0 })).toBe(Math.ceil(100 + 500 + 20));
    // a server-side fallback: each iteration at its own model
    const u = { input_tokens: 0, output_tokens: 0, iterations: [{ type: "message", model: MODELS.sonnet, input_tokens: 100, output_tokens: 0 }, { type: "fallback_message", model: "claude-sonnet-5", input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 1000 }] };
    expect(costMicros(MODELS.sonnet, u)).toBe(200 + 200);
  });
  it("the worst case of one question bounds the reservation", () => {
    expect(worstMicros("sonnet", 4, 2000)).toBe(180_000);
    expect(worstMicros("haiku", 4, 2000)).toBe(9_000);
  });
});

describe("scrubbing the question log", () => {
  it("removes addresses, signatures, e-mails, URLs and long digit strings; keeps 500 characters", () => {
    const q = `My wallet ${OWNER} and 0x${"ab".repeat(20)} mail me a@b.co see https://x.io/w/${OWNER} code 123456789 $200`;
    const s = scrubQuestion(q);
    expect(s).not.toContain(OWNER);
    expect(s).toContain("[address]");
    expect(s).toContain("[email]");
    expect(s).toContain("[url]");
    expect(s).toContain("[number]");
    expect(s).toContain("$200");
    expect(scrubQuestion("ab ".repeat(300)).length).toBe(500);
  });
  it("normalises repeats and finds a topic", () => {
    expect(normalizeQuestion("How far can SOL drop before $200?")).toBe(normalizeQuestion("how far can sol drop before $350"));
    expect(topicOf("what does repaying $200 change")).toBe("repay-add");
    expect(topicOf("how far can SOL fall before liquidation")).toBe("liq-price");
    expect(topicOf("write me a poem")).toBe("other");
  });
});

describe("number guard", () => {
  const cands = candidatesOf("s1", { fetched: { sol_price_usd: 140.12 }, calc: { liquidates_at_sol_usd: 98.37, distance_pct: 29.8, debt_usd: 12345.67 } });
  it("reads the numbers it checks and skips counts, years, dates, times, durations and ids", () => {
    const t = tokens("K1 has 2 legs. On 2026-12-10 at 14:05 UTC, 24 hours later, SOL $98.37 and 29.8% and $12.3k, step 3.");
    expect(t.map((x) => x.value)).toEqual([98.37, 29.8, 12300]);
  });
  it("matches tool numbers within the written rounding; user numbers; ≈ estimates; flags the rest", () => {
    const g = guardNumbers("SOL liquidates at $98.4 (about 30% away, from $140). Debt $12,346 or $12.3k. Repay $200. Penalty ≈5%. Fee 0.7%.", cands, "what does repaying $200 change?");
    const by = (s: string) => g.marks.filter((m) => m.status === s).length;
    expect(by("tool")).toBe(5);
    expect(by("user")).toBe(1);
    expect(by("estimate")).toBe(1);
    expect(by("unmatched")).toBe(1); // 0.7%
    expect(g.ok).toBe(false);
    expect(g.marks.find((m) => m.status === "tool" && m.kind === "fetched")).toBeTruthy(); // $140 is a chain read
  });
  it("a wrong number does not pass for a rounded one", () => {
    expect(guardNumbers("liquidates at $97.40", cands, "").ok).toBe(false);
    expect(guardNumbers("liquidates at $98.37", cands, "").ok).toBe(true);
  });
  it("advice check: imperative or 'you should' sentences, but not a refusal to advise", () => {
    expect(adviceSentences("You should repay $200 now.")).toHaveLength(1);
    expect(adviceSentences("I'd recommend adding collateral.")).toHaveLength(1);
    expect(adviceSentences("Repay $200 to be safe.")).toHaveLength(1);
    expect(adviceSentences("I can't tell you whether you should repay. Repaying $200 moves the price to $80.")).toHaveLength(0);
    expect(adviceSentences("If you repay $200, the liquidation price moves to $80.")).toHaveLength(0);
  });
});

describe("read-only chain client", () => {
  it("can only build getMultipleAccounts requests; no send, simulate or sign path exists", async () => {
    expect([...READ_METHODS]).toEqual(["getMultipleAccounts"]);
    const sent: string[] = [];
    const rpc = askRpc({ url: "https://rpc.test", fetchImpl: (async (_u: unknown, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)).method);
      return new Response(JSON.stringify({ result: { value: [null] } }));
    }) as typeof fetch });
    await rpc.gma(["11111111111111111111111111111111"]);
    expect(sent).toEqual(["getMultipleAccounts"]);
    expect(Object.keys(rpc).sort()).toEqual(["calls", "gma"]);
    const dir = path.join(process.cwd(), "lib/ask");
    for (const f of fs.readdirSync(dir)) {
      const src = fs.readFileSync(path.join(dir, f), "utf8");
      expect(src, f).not.toMatch(/sendTransaction|simulateTransaction|sendRawTransaction|signTransaction|Keypair|secretKey/);
    }
  });
});

describe("kamino_scenario tool", () => {
  it("validates its input", () => {
    expect(parseKaminoInput({ position: "k1", repay_usd: "200" })).toEqual({ position: "K1", repay_usd: 200 });
    expect(typeof parseKaminoInput({ position: "obligation" })).toBe("string");
    expect(typeof parseKaminoInput({ position: "K1", repay_usd: -1 })).toBe("string");
  });
  it("reads the position, labels chain values as fetched, and computes the repay scenario with the sheet's math", async () => {
    const r = await runKamino({ position: "K1", repay_usd: 200 }, { positions: { K1: OBLIGATION }, wallet: OWNER, rpc: chain() });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const res = r.result as { fetched: { debt: { token: string; amount: number }[] }; calc: { liquidates_if_sol: string; liquidates_at_sol_usd: number; distance_pct: number }; after_repay: { token: string; repay_usd: number; liquidates_at_sol_usd: number; liq_price_change_usd: number; distance_pct: number } };
    expect(res.fetched.debt[0]).toMatchObject({ token: "USDC", amount: 500 });
    expect(res.calc.liquidates_if_sol).toBe("falls");
    expect(res.after_repay).toMatchObject({ token: "USDC", repay_usd: 200 });
    expect(res.after_repay.liquidates_at_sol_usd).toBeLessThan(res.calc.liquidates_at_sol_usd);
    expect(res.after_repay.liq_price_change_usd).toBeLessThan(0);
    expect(res.after_repay.distance_pct).toBeGreaterThan(res.calc.distance_pct);
    expect(JSON.stringify(r.result)).not.toContain(OBLIGATION);
    expect(JSON.stringify(r.result)).not.toContain(OWNER);
  });
  it("refuses a position the shared wallet does not own, and unknown labels", async () => {
    expect(await runKamino({ position: "K1" }, { positions: { K1: OBLIGATION }, wallet: OTHER, rpc: chain() })).toEqual({ ok: false, error: "this position does not belong to the shared wallet" });
    expect((await runKamino({ position: "K2" }, { positions: { K1: OBLIGATION }, wallet: OWNER, rpc: chain() })).ok).toBe(false);
  });
});

describe("request body", () => {
  it("accepts a question, and a wallet with its Kamino positions only as a consented pair", () => {
    expect(parseAskBody(JSON.stringify({ question: "  hi  " }))).toEqual({ question: "hi", wallet: null, kamino: null, page: "w" });
    expect(parseAskBody(JSON.stringify({ question: "q", wallet: OWNER, kamino: [{ account: OBLIGATION, pair: "JitoSOL / USDC" }], page: "map" }))).toMatchObject({ wallet: OWNER, kamino: [{ account: OBLIGATION, pair: "JitoSOL / USDC" }], page: "map" });
    expect(parseAskBody(JSON.stringify({ question: "q", wallet: OWNER, kamino: [{ account: OBLIGATION, pair: "<script>" }] }))!.kamino![0].pair).toBe("");
    expect(parseAskBody(JSON.stringify({ question: "x".repeat(501) }))).toBeNull();
    expect(parseAskBody(JSON.stringify({ question: "q", wallet: "0xabc" }))).toBeNull();
    expect(parseAskBody("{")).toBeNull();
  });
});

describe("Ask request path (scripted model, in-memory store)", () => {
  it("answers the acceptance question: progress, tool, sources, streamed text = final text, guard passes, ≤ 10 store commands", async () => {
    const { run, events, store, calls, mem } = await ask(WALLET_INPUT, await acceptanceTurns());
    expect(run.outcome).toBe("answered");
    expect(run.model).toBe(MODELS.sonnet); // below 80 % of the day's budget
    expect(store.commands).toBeLessThanOrEqual(10);
    expect(store.commands).toBe(9);
    expect(store.trips).toBe(2);
    const kinds = events.map((e) => (e.t === "progress" ? `p:${e.text}` : e.t));
    expect(kinds[0]).toBe("p:Reading the question…");
    expect(kinds).toContain("p:Reading your Kamino position…");
    expect(kinds).toContain("source");
    expect(kinds.at(-1)).toBe("done");
    const streamed = events.filter((e): e is Extract<AskEvent, { t: "text" }> => e.t === "text").map((e) => e.d).join("");
    const done = events.at(-1) as Extract<AskEvent, { t: "done" }>;
    expect(streamed).toBe(done.text);
    expect(run.guard!.ok).toBe(true);
    expect(run.guard!.counts.estimate).toBe(1);
    expect(done.estimate).toBe(true);
    expect(done.sources[0]).toMatchObject({ id: "s1", kind: "calc", name: "Kamino K1" });
    expect(run.advice).toEqual([]);
    // the model got: the frozen cached system prompt, the tool only with a shared wallet, no addresses, Sonnet's fallback
    expect(calls).toHaveLength(2);
    expect(calls[0].system).toEqual([{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }]);
    expect(calls[0]).toMatchObject({ model: MODELS.sonnet, output_config: { effort: "low" }, betas: [FALLBACK_BETA], fallbacks: "default", max_tokens: 2000 });
    expect(JSON.stringify(calls)).not.toContain(OWNER);
    expect(JSON.stringify(calls)).not.toContain(OBLIGATION);
    // thinking blocks go back unchanged with the tool result
    expect((calls[1].messages[1].content as { type: string }[])[0].type).toBe("thinking");
    // the log entry: scrubbed, no answer text, no address; cost and tokens recorded
    const log = (mem.dump().get(logKey(dayId(NOW))) as string[]).map((x) => JSON.parse(x) as LogEntry);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ out: "answered", who: "anon", wallet: true, tools: ["kamino_scenario"], calls: 2, topic: "repay-add", guard: { un: 0 }, advice: 0 });
    expect(log[0].usd).toBe(run.costMicros);
    expect(run.costMicros).toBeGreaterThan(0);
    expect(JSON.stringify(log)).not.toContain(OWNER);
    expect(JSON.stringify(log)).not.toContain("203.0.113.7");
    expect(JSON.stringify(log)).not.toContain("liquidates if SOL falls"); // the answer is not kept
    expect(mem.ttl(logKey(dayId(NOW)))).toBe(90 * 86_400);
    // the reservation was replaced by the real cost
    expect(Number(mem.dump().get(usdKey(dayId(NOW))))).toBe(run.costMicros);
  });

  it("without a shared wallet no tool is offered and no chain read happens", async () => {
    const { run, calls } = await ask({ question: "How does Kamino liquidate a loan?", wallet: null, kamino: null, page: "w" }, [msg([{ type: "text", text: "Kamino liquidates part of the debt when the buffer reaches 0." }], "end_turn")]);
    expect(run.outcome).toBe("answered");
    expect(calls[0].tools).toBeUndefined();
    expect((calls[0].messages[0].content as { text: string }[])[0].text).toBe("No wallet is shared for this question.");
  });

  it("one question a day per network without login: the second is refused by the store, then in memory (0 commands)", async () => {
    const mem = memoryStore(() => NOW);
    const memory = new AskMemory();
    const turn = () => [msg([{ type: "text", text: "Ok." }], "end_turn")];
    expect((await ask(WALLET_INPUT, turn(), { store: mem, memory })).run.outcome).toBe("answered");
    const second = await ask(WALLET_INPUT, turn(), { store: mem, memory });
    expect(second.run.outcome).toBe("quota");
    expect(second.calls).toHaveLength(0);
    expect(second.store.commands).toBe(9);
    expect(second.events).toEqual([{ t: "error", code: "quota", message: "No questions left today. More at 00:00 UTC.", left: 0 }]);
    expect(memory.check("203.0.113.7", anon(), NOW)).toBe("quota");
    // a logged-in account has 5
    const user = userIdentity("a@b.co", SALT, NOW);
    for (let i = 0; i < 5; i++) expect((await ask(WALLET_INPUT, turn(), { store: mem, id: user })).run.outcome).toBe("answered");
    expect((await ask(WALLET_INPUT, turn(), { store: mem, id: user })).run.outcome).toBe("quota");
    // the refused questions gave back their reservation
    const log = (mem.dump().get(logKey(dayId(NOW))) as string[]).map((x) => JSON.parse(x) as LogEntry);
    expect(Number(mem.dump().get(usdKey(dayId(NOW))))).toBe(log.reduce((s, e) => s + e.usd, 0));
  });

  it("floods stop in memory: per-network bucket, before any store command", () => {
    const memory = new AskMemory();
    const id = anon();
    let refused = 0;
    for (let i = 0; i < 20; i++) if (memory.check("203.0.113.7", id, NOW) === "flood") refused++;
    expect(refused).toBe(14);
  });

  it("Haiku only from 80 % of the day's budget; off when even Haiku's worst case would pass the cap", async () => {
    const mem = memoryStore(() => NOW);
    await mem.pipeline([["SET", usdKey(dayId(NOW)), String(800_000)]]);
    const a = await ask(WALLET_INPUT, [msg([{ type: "text", text: "Ok." }], "end_turn")], { store: mem });
    expect(a.run.model).toBe(MODELS.haiku);
    expect(a.calls[0].betas).toBeUndefined(); // Haiku 5.5 has no server-side fallback
    await mem.pipeline([["SET", usdKey(dayId(NOW)), String(995_000)]]);
    const memory = new AskMemory();
    const b = await ask(WALLET_INPUT, [], { store: mem, id: anon("198.51.100.9"), memory });
    expect(b.run.outcome).toBe("budget");
    expect(b.events[0]).toMatchObject({ t: "error", code: "off" });
    expect(b.calls).toHaveLength(0);
    expect(memory.check("192.0.2.1", anon("192.0.2.1"), NOW)).toBe("off"); // held in memory: no store command
  });

  it("store unreachable: Ask is off, the model is never called", async () => {
    const model = scripted([msg([{ type: "text", text: "x" }], "end_turn")]);
    const events: AskEvent[] = [];
    const run = await runAsk(WALLET_INPUT, anon(), { store: { pipeline: async () => { throw new Error("down"); } }, stream: model.stream, rpc: chain(), config: CFG, now: () => NOW }, (e) => events.push(e));
    expect(run.outcome).toBe("store_error");
    expect(model.calls).toHaveLength(0);
    expect(events).toEqual([{ t: "error", code: "off", message: "Ask Krok is off for now. It is back at 00:00 UTC." }]);
  });

  it("a refusal shows the refusal line and is logged", async () => {
    const { run, events } = await ask(WALLET_INPUT, [msg([], "refusal")]);
    expect(run.outcome).toBe("refusal");
    expect(events.at(-1)).toMatchObject({ t: "error", code: "refusal" });
  });

  it("the last allowed call offers no tool use, so the loop ends with text", async () => {
    const tool = (i: number) => msg([{ type: "tool_use", id: `toolu_${i}`, name: "kamino_scenario", input: { position: "K1" } }], "tool_use");
    const { run, calls } = await ask(WALLET_INPUT, [tool(1), tool(2), tool(3), msg([{ type: "text", text: "Done." }], "end_turn")]);
    expect(calls).toHaveLength(4);
    expect(calls[3].tool_choice).toEqual({ type: "none" });
    expect(calls[0].tool_choice).toBeUndefined();
    expect(run.outcome).toBe("answered");
  });

  it("a tool error goes back to the model as an error result; the position of another wallet is never read for it", async () => {
    const { calls } = await ask(WALLET_INPUT, [msg([{ type: "tool_use", id: "toolu_1", name: "kamino_scenario", input: { position: "K1" } }], "tool_use"), msg([{ type: "text", text: "I could not read it." }], "end_turn")], { owner: OTHER });
    const res = (calls[1].messages[2].content as { is_error?: boolean; content: string }[])[0];
    expect(res).toMatchObject({ is_error: true, content: "this position does not belong to the shared wallet" });
  });
});

describe("Anthropic spend limit / billing errors (recorded-shape responses through the real SDK client)", () => {
  const fixtures = JSON.parse(fs.readFileSync(path.join(process.cwd(), "test/fixtures/ask/anthropic-errors.json"), "utf8")) as Record<"spendLimit" | "billing" | "overloaded", { status: number; headers: Record<string, string>; body: unknown }>;
  const client = (f: (typeof fixtures)["spendLimit"]) => {
    let calls = 0;
    const c = new Anthropic({
      apiKey: "test-key-not-real",
      maxRetries: 0,
      fetch: (async () => {
        calls++;
        return new Response(JSON.stringify(f.body), { status: f.status, headers: f.headers });
      }) as typeof fetch,
    });
    return { c, count: () => calls };
  };

  for (const k of ["spendLimit", "billing"] as const) {
    it(`${k}: Ask shows "off for now", closes the day (store and memory), logs it, and does not retry`, async () => {
      const { c, count } = client(fixtures[k]);
      const mem = memoryStore(() => NOW);
      const memory = new AskMemory();
      const events: AskEvent[] = [];
      const run = await runAsk(WALLET_INPUT, anon(), { store: countingStore(mem), stream: anthropicStream(c), rpc: chain(), config: CFG, now: () => NOW, memory }, (e) => events.push(e));
      expect(run.outcome).toBe("spend_limit");
      expect(count()).toBe(1);
      expect(events.at(-1)).toMatchObject({ t: "error", code: "off", message: "Ask Krok is off for now. It is back at 00:00 UTC." });
      const log = (mem.dump().get(logKey(dayId(NOW))) as string[]).map((x) => JSON.parse(x) as LogEntry);
      expect(log[0].out).toBe("spend_limit");
      // the identity's question was given back; the day's counter now refuses every next question without a model call
      expect(Number(mem.dump().get(qKey(anon().key, dayId(NOW))))).toBe(0);
      expect(memory.check("198.51.100.1", anon("198.51.100.1"), NOW + 3_600_000)).toBe("off");
      const next = await precheck(mem, anon("198.51.100.2"), NOW, CFG);
      expect(next).toMatchObject({ ok: false, why: "budget" });
    });
  }

  it("an overloaded error is an ordinary error: not a closed day, the question is given back", async () => {
    const { c, count } = client(fixtures.overloaded);
    const mem = memoryStore(() => NOW);
    const events: AskEvent[] = [];
    const run = await runAsk(WALLET_INPUT, anon(), { store: mem, stream: anthropicStream(c), rpc: chain(), config: CFG, now: () => NOW }, (e) => events.push(e));
    expect(run.outcome).toBe("error");
    expect(count()).toBe(1);
    expect(isSpendLimit(new Anthropic.APIError(529, undefined, "x", undefined))).toBe(false);
    expect((await precheck(mem, anon("198.51.100.2"), NOW, CFG)).ok).toBe(true);
  });
});

describe("browser side", () => {
  it("reads the NDJSON stream into events, across chunk boundaries; a JSON refusal becomes one error event", async () => {
    const lines = [{ t: "progress", text: "Reading the question…" }, { t: "text", d: "SOL $98" }, { t: "done", text: "SOL $98", marks: [], sources: [], estimate: false, left: 0 }].map((e) => JSON.stringify(e) + "\n").join("");
    const chunks = [lines.slice(0, 17), lines.slice(17, 60), lines.slice(60)];
    const body = new ReadableStream<Uint8Array>({ start(c) { for (const x of chunks) c.enqueue(new TextEncoder().encode(x)); c.close(); } });
    const got: AskEvent[] = [];
    await askStream({ question: "q" }, (e) => got.push(e), undefined, (async () => new Response(body, { headers: { "content-type": "application/x-ndjson" } })) as typeof fetch);
    expect(got.map((e) => e.t)).toEqual(["progress", "text", "done"]);
    const refused: AskEvent[] = [];
    await askStream({ question: "q" }, (e) => refused.push(e), undefined, (async () => Response.json({ ok: false, code: "quota" }, { status: 429 })) as typeof fetch);
    expect(refused).toEqual([{ t: "error", code: "quota", message: "No questions left today. More at 00:00 UTC." }]);
    const cut: AskEvent[] = [];
    const half = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode(JSON.stringify({ t: "text", d: "x" }) + "\n")); c.close(); } });
    await askStream({ question: "q" }, (e) => cut.push(e), undefined, (async () => new Response(half, { headers: { "content-type": "application/x-ndjson" } })) as typeof fetch);
    expect(cut.at(-1)).toMatchObject({ t: "error", code: "error" });
  });
  it("suggested questions follow the page; the position a card asked about is sent first (K1)", () => {
    const a = { rowId: "w|kamino:a", account: "a", pair: "SOL / USDC" }, b = { rowId: "w|kamino:b", account: "b", pair: "JitoSOL / USDC" };
    expect(chipsFor({ page: "w", wallet: "w", kamino: [a] }, a)[0]).toBe("How far is my SOL / USDC loan from liquidation?");
    expect(chipsFor({ page: "map", wallet: null, kamino: [] }, undefined)[0]).toBe("What is a liquidation wall?");
    expect(orderPositions([a, b], "w|kamino:b").map((p) => p.account)).toEqual(["b", "a"]);
    expect(orderPositions([a, b]).map((p) => p.account)).toEqual(["a", "b"]);
  });
});

describe("owner view (/api/stats/ask)", () => {
  it("counts questions, outcomes, cost per day and per answer, topics and top questions from the day logs", async () => {
    const mem = memoryStore(() => NOW);
    const memory = new AskMemory();
    const turn = () => [msg([{ type: "text", text: "Kamino liquidates when the buffer reaches 0." }], "end_turn")];
    await ask({ ...WALLET_INPUT, question: "How far can SOL drop before $200?" }, turn(), { store: mem, memory });
    await ask({ ...WALLET_INPUT, question: "how far can sol drop before $350" }, turn(), { store: mem, memory }); // quota
    await ask({ ...WALLET_INPUT, question: "How does Kamino liquidate?" }, [msg([], "refusal")], { store: mem, id: anon("192.0.2.44") });
    const s = await askStats(mem, NOW, 7);
    expect(s.days).toHaveLength(7);
    expect(s.days[0]).toMatchObject({ date: dayId(NOW), questions: 3, answered: 1, outcomes: { answered: 1, quota: 1, refusal: 1 } });
    expect(s.days[0].usd).toBeGreaterThan(0);
    expect(s.totals).toMatchObject({ questions: 3, answered: 1, refusals: 1, spendLimitStops: 0, walletShared: 3 });
    expect(s.topQuestions[0]).toMatchObject({ count: 2, topic: "liq-price" });
    expect(JSON.stringify(s)).not.toContain(OWNER);
    expect((await askStats(mem, NOW, 500)).days).toHaveLength(90);
  });
});

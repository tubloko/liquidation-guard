// Ask Krok's request path after the route's gates (plan §3 steps 3, 5–8; the router of step 4 is skipped in the spike):
// store pre-check (quota, global cap, $ cap → model), the model loop with the one read-only tool, the number guard,
// then the store settlement and the scrubbed log entry. All I/O is injected (store, model stream, chain reads, clock),
// so tests run it with a scripted model and an in-memory store, and the eval script runs it unchanged.
//
// Model calls: Anthropic Messages API, streamed (SDK `beta.messages.stream`), effort low, adaptive thinking (the
// default; thinking blocks are passed back unchanged), at most `maxIterations` calls of `maxTokens` each; the last
// allowed call offers no tool use (tool_choice none) so the loop always ends with text. Sonnet 5.5 asks for the
// server-side fallback ("default", beta server-side-fallback-2026-07-01); Haiku 5.5 has none. The SDK client is built
// with maxRetries 0: a spend-limit 429 or a billing error is never retried; Ask closes for the day instead.
import Anthropic from "@anthropic-ai/sdk";
import type {
  BetaContentBlock, BetaMessage, BetaMessageContentParam, BetaMessageParam, BetaMessageStreamParams, BetaRawMessageStreamEvent, BetaToolResultBlockParam, BetaUsage,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { AskConfig, ModelKey } from "./config";
import { MODELS } from "./config";
import { adviceSentences, candidatesOf, guardNumbers, type Candidate, type GuardResult } from "./guard";
import { KAMINO_TOOL, runKamino } from "./kamino";
import { costMicros } from "./pricing";
import { contextText, SYSTEM, type PositionRef } from "./prompt";
import { AskMemory, precheck, settle, type Identity } from "./quota";
import type { AskRpc } from "./rpc";
import { normalizeQuestion, scrubQuestion, topicOf, type Topic } from "./scrub";
import { ERRORS, PROGRESS, type AskErrorCode, type AskEvent, type AskSource } from "./shared";
import type { AskStore } from "./store";

export type StreamFn = (
  params: BetaMessageStreamParams,
  opts: { signal?: AbortSignal },
) => AsyncIterable<BetaRawMessageStreamEvent | { type: string }> & { finalMessage(): Promise<BetaMessage> };

/** The production model client: no SDK retries (a spend-limit or billing error must not be retried in a loop). */
export function anthropicClient(apiKey?: string): Anthropic {
  return new Anthropic({ apiKey, maxRetries: 0, timeout: 50_000 });
}
export const anthropicStream = (client: Anthropic): StreamFn => (params, opts) => client.beta.messages.stream(params, opts);

export const FALLBACK_BETA = "server-side-fallback-2026-07-01";

/** Anthropic said the money is used up: the workspace / org spend limit (429 enforced_spend_limit_reached, the
 *  contract limit) or a billing problem (402 billing_error). Branches on the SDK's parsed code and type, not text. */
export function isSpendLimit(e: unknown): boolean {
  if (!(e instanceof Anthropic.APIError)) return false;
  return e.errorCode === "enforced_spend_limit_reached" || e.errorCode === "contract_spend_limit_reached" || e.type === "billing_error" || e.status === 402;
}

export type Outcome = "answered" | "quota" | "budget" | "busy" | "refusal" | "error" | "spend_limit" | "aborted" | "store_error";

export interface LogEntry {
  v: 1;
  at: string;
  page: string;
  who: "anon" | "user";
  out: Outcome;
  model: string | null;
  topic: Topic;
  tools: string[];
  calls: number;
  tok: { in: number; out: number; cr: number; cw: number };
  /** micro-USD */
  usd: number;
  ms: number;
  ttfp: number | null;
  ttft: number | null;
  wallet: boolean;
  guard?: { n: number; tool: number; user: number; est: number; un: number };
  advice?: number;
  /** Scrubbed question (lib/ask/scrub.ts) and its normalised form. */
  q: string;
  qn: string;
}

export interface AskInput {
  question: string;
  /** The consented wallet, or null (not shared for this question). */
  wallet: string | null;
  /** Its Kamino positions (obligation account + token pair), only with a wallet. */
  kamino: { account: string; pair: string }[] | null;
  page: string;
}

export interface AskDeps {
  store: AskStore;
  stream: StreamFn;
  rpc: AskRpc;
  config: AskConfig;
  now?: () => number;
  memory?: AskMemory;
  /** The eval's fixed model. */
  forceModel?: ModelKey;
}

export interface AskRun {
  outcome: Outcome;
  model: string | null;
  text: string;
  costMicros: number;
  calls: number;
  usage: LogEntry["tok"];
  guard: GuardResult | null;
  advice: string[];
  ms: number;
  ttfp: number | null;
  ttft: number | null;
  sources: AskSource[];
  entry: LogEntry | null;
  /** The tool results the model saw (eval and tests). */
  toolResults: unknown[];
}

type Usage = Pick<BetaUsage, "input_tokens" | "output_tokens" | "cache_creation_input_tokens" | "cache_read_input_tokens" | "iterations">;
const zeroTok = () => ({ in: 0, out: 0, cr: 0, cw: 0 });

export async function runAsk(input: AskInput, id: Identity, deps: AskDeps, emit: (e: AskEvent) => void, signal?: AbortSignal): Promise<AskRun> {
  const clock = deps.now ?? Date.now;
  const t0 = clock();
  const c: AskConfig = deps.config;
  const scrubbed = scrubQuestion(input.question);
  const toolNames: string[] = [];
  const run: AskRun = { outcome: "error", model: null, text: "", costMicros: 0, calls: 0, usage: zeroTok(), guard: null, advice: [], ms: 0, ttfp: null, ttft: null, sources: [], entry: null, toolResults: [] };
  const fail = (code: AskErrorCode, left?: number | null) => emit({ t: "error", code, message: ERRORS[code], ...(left !== undefined ? { left } : null) });
  const entryOf = (): LogEntry => ({
    v: 1, at: new Date(t0).toISOString(), page: input.page, who: id.kind, out: run.outcome, model: run.model, topic: topicOf(scrubbed),
    tools: [...new Set(toolNames)], calls: run.calls, tok: run.usage, usd: run.costMicros, ms: run.ms,
    ttfp: run.ttfp, ttft: run.ttft, wallet: !!input.wallet,
    ...(run.guard ? { guard: { n: run.guard.counts.numbers, tool: run.guard.counts.tool, user: run.guard.counts.user, est: run.guard.counts.estimate, un: run.guard.counts.unmatched } } : null),
    ...(run.outcome === "answered" ? { advice: run.advice.length } : null),
    q: scrubbed, qn: normalizeQuestion(scrubbed),
  });

  // ---- round trip 1: caps -----------------------------------------------------------------------------------------
  const pre = await precheck(deps.store, id, t0, c, deps.forceModel).catch(() => null);
  if (!pre) {
    run.outcome = "store_error";
    run.ms = clock() - t0;
    fail("off"); // fail closed: without the store the caps cannot be enforced
    return run;
  }
  const finish = async (o: { refund?: boolean; closeDay?: number } = {}) => {
    run.ms = clock() - t0;
    run.entry = entryOf();
    try {
      await settle(deps.store, { id, now: t0, reserved: pre.reserved, cost: run.costMicros, entry: JSON.stringify(run.entry), logDays: c.logDays, ...o });
    } catch {
      // The answer is already out; a lost log entry is not worth an error to the user.
    }
    return run;
  };
  if (!pre.ok) {
    run.outcome = pre.why === "quota" ? "quota" : pre.why === "global" ? "busy" : "budget";
    if (pre.code === "quota") deps.memory?.markUsed(id, t0);
    else deps.memory?.close(pre.code, t0);
    fail(pre.code, pre.left);
    return finish();
  }

  // ---- the model loop ---------------------------------------------------------------------------------------------
  const model = MODELS[pre.model];
  run.model = model;
  const positions: Record<string, string> = {};
  const refs: PositionRef[] | null = input.wallet ? (input.kamino ?? []).map((k, i) => ((positions[`K${i + 1}`] = k.account), { label: `K${i + 1}`, pair: k.pair })) : null;
  const tools = input.wallet ? [KAMINO_TOOL] : undefined;
  const messages: BetaMessageParam[] = [{ role: "user", content: [{ type: "text", text: contextText(refs) }, { type: "text", text: input.question }] }];
  const candidates: Candidate[] = [];
  const progress = (text: string) => {
    if (run.ttfp === null) run.ttfp = clock() - t0;
    emit({ t: "progress", text });
  };
  progress(PROGRESS.start);

  let wrote = false;
  try {
    for (let i = 1; i <= c.maxIterations; i++) {
      const last = i === c.maxIterations;
      const params: BetaMessageStreamParams = {
        model,
        max_tokens: c.maxTokens,
        system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }],
        messages,
        output_config: { effort: "low" },
        ...(tools ? { tools, ...(last ? { tool_choice: { type: "none" as const } } : null) } : null),
        ...(pre.model === "sonnet" ? { betas: [FALLBACK_BETA], fallbacks: "default" as const } : null),
      };
      run.calls++;
      const s = deps.stream(params, { signal });
      const turn: { u: Usage | null } = { u: null };
      let msg: BetaMessage;
      try {
        for await (const ev of s) {
          const e = ev as BetaRawMessageStreamEvent;
          if (e.type === "message_start") turn.u = { ...e.message.usage };
          else if (e.type === "message_delta" && turn.u) turn.u = { ...turn.u, output_tokens: e.usage.output_tokens ?? turn.u.output_tokens };
          else if (e.type === "content_block_start" && e.content_block.type === "tool_use") progress(e.content_block.name === KAMINO_TOOL.name ? PROGRESS.kamino : PROGRESS.start);
          else if (e.type === "content_block_start" && e.content_block.type === "text") {
            if (run.text && !/\s$/.test(run.text)) {
              run.text += "\n\n";
              emit({ t: "text", d: "\n\n" });
            }
          } else if (e.type === "content_block_delta" && e.delta.type === "text_delta" && e.delta.text) {
            if (!wrote) {
              wrote = true;
              run.ttft = clock() - t0;
              progress(PROGRESS.writing);
            }
            run.text += e.delta.text;
            emit({ t: "text", d: e.delta.text });
          }
        }
        msg = await s.finalMessage();
      } catch (e) {
        if (turn.u) addUsage(run, model, turn.u); // what this call used before it failed
        throw e;
      }
      addUsage(run, msg.model ?? model, msg.usage);
      if (msg.stop_reason === "refusal") {
        run.outcome = "refusal";
        fail("refusal");
        return finish();
      }
      const uses = msg.content.filter((b): b is Extract<BetaContentBlock, { type: "tool_use" }> => b.type === "tool_use");
      if (!uses.length || msg.stop_reason !== "tool_use" || last) break;
      messages.push({ role: "assistant", content: msg.content as BetaMessageContentParam });
      const results: BetaToolResultBlockParam[] = [];
      for (const u of uses) {
        toolNames.push(u.name.slice(0, 40));
        if (u.name !== KAMINO_TOOL.name || !input.wallet) {
          results.push({ type: "tool_result", tool_use_id: u.id, is_error: true, content: "unknown tool" });
          continue;
        }
        const r = await runKamino(u.input, { positions, wallet: input.wallet, rpc: deps.rpc });
        if (!r.ok) {
          results.push({ type: "tool_result", tool_use_id: u.id, is_error: true, content: r.error });
          continue;
        }
        const sid = `s${run.sources.length + 1}`;
        const source: AskSource = { id: sid, kind: "calc", name: r.name, at: r.at };
        run.sources.push(source);
        run.toolResults.push(r.result);
        candidates.push(...candidatesOf(sid, r.result));
        emit({ t: "source", source });
        results.push({ type: "tool_result", tool_use_id: u.id, content: JSON.stringify({ source: sid, ...r.result }) });
      }
      messages.push({ role: "user", content: results });
    }
  } catch (e) {
    if (signal?.aborted || e instanceof Anthropic.APIUserAbortError) {
      run.outcome = "aborted";
      return finish();
    }
    if (isSpendLimit(e)) {
      run.outcome = "spend_limit";
      deps.memory?.close("off", t0, true);
      fail("off", pre.left + 1);
      return finish({ refund: true, closeDay: c.dailyMicros });
    }
    run.outcome = "error";
    fail("error", pre.left + 1);
    return finish({ refund: true });
  }

  if (!run.text.trim()) {
    run.outcome = "error";
    fail("error", pre.left + 1);
    return finish({ refund: true });
  }
  run.outcome = "answered";
  run.guard = guardNumbers(run.text, candidates, input.question);
  run.advice = adviceSentences(run.text);
  emit({ t: "done", text: run.text, marks: run.guard.marks, sources: run.sources, estimate: run.guard.counts.estimate + run.guard.counts.unmatched > 0, left: pre.left });
  return finish();
}

function addUsage(run: AskRun, model: string, u: Usage) {
  run.costMicros += costMicros(model, u);
  run.usage.in += u.input_tokens ?? 0;
  run.usage.out += u.output_tokens ?? 0;
  run.usage.cr += u.cache_read_input_tokens ?? 0;
  run.usage.cw += u.cache_creation_input_tokens ?? 0;
}

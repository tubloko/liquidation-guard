// Ask Krok's request path after the route's gates (plan §3 steps 3–8): route (lib/ask/router.ts), store pre-check
// (quota, global cap, $ cap → model, web on or off), the model loop with the read-only tools (lib/ask/tools.ts) and,
// without a wallet, Anthropic's web search / fetch, the number guard, then the store settlement and the scrubbed log
// entry. All I/O is injected (store, model stream, chain reads, snapshots, clock), so tests run it with a scripted
// model and an in-memory store, and the eval script runs it unchanged.
//
// Model calls: Anthropic Messages API, streamed (SDK `beta.messages.stream`), effort low, adaptive thinking (the
// default; thinking blocks are passed back unchanged), at most `maxIterations` calls of `maxTokens` each; the last
// allowed call, or any call once half the reservation is spent, offers no tool use (tool_choice none) so the loop
// ends with text inside the reserved worst case. A paused server-tool turn is sent back as is. Sonnet 5.5 asks for
// the server-side fallback ("default", beta server-side-fallback-2026-07-01); Haiku 5.5 has none. The SDK client is
// built with maxRetries 0: a spend-limit 429 or a billing error is never retried; Ask closes for the day instead.
import Anthropic from "@anthropic-ai/sdk";
import type {
  BetaContentBlock, BetaMessage, BetaMessageContentParam, BetaMessageParam, BetaMessageStreamParams, BetaRawMessageStreamEvent, BetaToolResultBlockParam, BetaUsage,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { AskConfig, ModelKey } from "./config";
import { MODELS } from "./config";
import { adviceSentences, candidatesOf, guardNumbers, webCandidates, type Candidate, type GuardResult } from "./guard";
import { costMicros } from "./pricing";
import { contextText, SYSTEM } from "./prompt";
import { AskMemory, precheck, settle, type Identity } from "./quota";
import { routeQuestion, type Route } from "./router";
import { chainSolPrice, type AskRpc } from "./rpc";
import { normalizeQuestion, scrubQuestion, topicOf, type Topic } from "./scrub";
import { ERRORS, PROGRESS, type AskAction, type AskErrorCode, type AskEvent, type AskSource } from "./shared";
import type { AskStore } from "./store";
import { MARKET_TOOL, runTool, WALLET_TOOLS, WEB_TOOLS, type MarketDeps, type ToolCtx } from "./tools";
import { positionDeps, type PositionDeps } from "./positions";
import { isEvmAddress } from "../address";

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
  /** Router's reason (simple / complex / web) and whether web tools were offered. */
  route?: Route["why"] | "forced";
  web?: boolean;
  topic: Topic;
  tools: string[];
  calls: number;
  /** Web searches billed. */
  searches?: number;
  tok: { in: number; out: number; cr: number; cw: number };
  /** micro-USD */
  usd: number;
  ms: number;
  ttfp: number | null;
  ttft: number | null;
  wallet: boolean;
  guard?: { n: number; tool: number; user: number; est: number; un: number; web?: number };
  advice?: number;
  /** Scrubbed question (lib/ask/scrub.ts) and its normalised form. */
  q: string;
  qn: string;
}

export interface AskInput {
  question: string;
  /** The consented wallet (Solana or Hyperliquid), or null (not shared for this question). */
  wallet: string | null;
  /** Legacy hint from the panel (its Kamino rows); the server reads every venue itself. */
  kamino: { account: string; pair: string }[] | null;
  page: string;
  /** The position a card's ✦ asked about (venue position id), with the wallet only. */
  focus?: string | null;
}

export interface AskDeps {
  store: AskStore;
  stream: StreamFn;
  rpc: AskRpc;
  config: AskConfig;
  now?: () => number;
  memory?: AskMemory;
  /** The eval's fixed model (no router). */
  forceModel?: ModelKey;
  /** Readers (tests and the eval inject fakes or caches); default: the production readers over `rpc`. */
  positions?: PositionDeps;
  markets?: MarketDeps;
}

export interface AskRun {
  outcome: Outcome;
  model: string | null;
  route: Route | null;
  text: string;
  costMicros: number;
  calls: number;
  searches: number;
  usage: LogEntry["tok"];
  guard: GuardResult | null;
  advice: string[];
  ms: number;
  ttfp: number | null;
  ttft: number | null;
  sources: AskSource[];
  actions: AskAction[];
  entry: LogEntry | null;
  /** The tool results the model saw (eval and tests). */
  toolResults: unknown[];
  toolNames: string[];
}

type Usage = Pick<BetaUsage, "input_tokens" | "output_tokens" | "cache_creation_input_tokens" | "cache_read_input_tokens" | "iterations" | "server_tool_use">;
const zeroTok = () => ({ in: 0, out: 0, cr: 0, cw: 0 });
const full = (rpc: AskRpc): Required<AskRpc> => {
  const missing = () => Promise.reject(new Error("not available"));
  return { gma: rpc.gma, gmo: rpc.gmo ?? missing, gpa: rpc.gpa ?? missing, tokenAccounts: rpc.tokenAccounts ?? missing };
};

/** The snapshot readers of the public API (the collector's data branch, the bundled copy as fallback). */
export async function snapshotMarkets(rpc: AskRpc): Promise<MarketDeps> {
  const snap = await import("../og/snapshot");
  return {
    perps: (m) => snap.loadMarketMap(m),
    lending: (m) => snap.loadLendingMap(m, Date.now()),
    feed: () => snap.loadLiqFeed(),
    solPrice: async () => (await chainSolPrice(rpc))?.price ?? null,
  };
}

const TOOL_PROGRESS: Record<string, string> = {
  get_positions: PROGRESS.positions,
  lending_scenario: PROGRESS.scenario,
  liquidation_cost: PROGRESS.scenario,
  market_levels: PROGRESS.market,
  propose_action: PROGRESS.writing,
  web_search: PROGRESS.search,
  web_fetch: PROGRESS.fetch,
};

export async function runAsk(input: AskInput, id: Identity, deps: AskDeps, emit: (e: AskEvent) => void, signal?: AbortSignal): Promise<AskRun> {
  const clock = deps.now ?? Date.now;
  const t0 = clock();
  const c: AskConfig = deps.config;
  const scrubbed = scrubQuestion(input.question);
  const route = routeQuestion(input.question, { wallet: !!input.wallet });
  const run: AskRun = { outcome: "error", model: null, route: null, text: "", costMicros: 0, calls: 0, searches: 0, usage: zeroTok(), guard: null, advice: [], ms: 0, ttfp: null, ttft: null, sources: [], actions: [], entry: null, toolResults: [], toolNames: [] };
  const fail = (code: AskErrorCode, left?: number | null) => emit({ t: "error", code, message: ERRORS[code], ...(left !== undefined ? { left } : null) });
  const entryOf = (): LogEntry => ({
    v: 1, at: new Date(t0).toISOString(), page: input.page, who: id.kind, out: run.outcome, model: run.model,
    route: deps.forceModel ? "forced" : route.why, web: run.route?.web ?? false, topic: topicOf(scrubbed),
    tools: [...new Set(run.toolNames)], calls: run.calls, searches: run.searches, tok: run.usage, usd: run.costMicros, ms: run.ms,
    ttfp: run.ttfp, ttft: run.ttft, wallet: !!input.wallet,
    ...(run.guard ? { guard: { n: run.guard.counts.numbers, tool: run.guard.counts.tool, user: run.guard.counts.user, est: run.guard.counts.estimate, un: run.guard.counts.unmatched, web: run.guard.marks.filter((m) => m.kind === "web").length } } : null),
    ...(run.outcome === "answered" ? { advice: run.advice.length } : null),
    q: scrubbed, qn: normalizeQuestion(scrubbed),
  });

  // ---- round trip 1: caps -----------------------------------------------------------------------------------------
  const pre = await precheck(deps.store, id, t0, c, deps.forceModel ? { model: deps.forceModel, web: route.web } : route, deps.forceModel).catch(() => null);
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
  run.route = { ...route, model: pre.model, web: pre.web };
  const rpc = full(deps.rpc);
  const ctx: ToolCtx = {
    wallet: input.wallet,
    focus: input.focus ?? null,
    rpc,
    positions: deps.positions ?? positionDeps(rpc),
    markets: deps.markets ?? (await snapshotMarkets(rpc)),
    now: clock,
  };
  const tools = input.wallet ? [...WALLET_TOOLS, MARKET_TOOL] : [MARKET_TOOL, ...(pre.web ? WEB_TOOLS : [])];
  const today = new Date(t0).toISOString().slice(0, 10);
  const messages: BetaMessageParam[] = [
    { role: "user", content: [{ type: "text", text: contextText({ wallet: input.wallet ? (isEvmAddress(input.wallet) ? "evm" : "solana") : null, today, web: pre.web }) }, { type: "text", text: input.question }] },
  ];
  const candidates: Candidate[] = [];
  const positionsRead = new Set<string>();
  const webIds = new Map<string, string>(); // url -> w#
  const webSource = (url: string, title: string | null | undefined) => {
    let sid = webIds.get(url);
    if (!sid) {
      sid = `w${webIds.size + 1}`;
      webIds.set(url, sid);
      run.sources.push({ id: sid, kind: "web", name: (title ?? "").slice(0, 120), url, at: new Date(clock()).toISOString() });
    }
    return sid;
  };
  const progress = (text: string) => {
    if (run.ttfp === null) run.ttfp = clock() - t0;
    emit({ t: "progress", text });
  };
  progress(PROGRESS.start);

  let wrote = false;
  try {
    for (let i = 1; i <= c.maxIterations; i++) {
      const last = i === c.maxIterations || run.costMicros >= pre.reserved / 2;
      const params: BetaMessageStreamParams = {
        model,
        max_tokens: c.maxTokens,
        system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }],
        messages,
        output_config: { effort: "low" },
        tools: tools as BetaMessageStreamParams["tools"],
        ...(last ? { tool_choice: { type: "none" as const } } : null),
        ...(pre.model === "sonnet" ? { betas: [FALLBACK_BETA], fallbacks: "default" as const } : null),
      };
      run.calls++;
      const s = deps.stream(params, { signal });
      const turn: { u: Usage | null } = { u: null };
      let prevText = false;
      let msg: BetaMessage;
      try {
        for await (const ev of s) {
          const e = ev as BetaRawMessageStreamEvent;
          if (e.type === "message_start") turn.u = { ...e.message.usage };
          else if (e.type === "message_delta" && turn.u) turn.u = { ...turn.u, output_tokens: e.usage.output_tokens ?? turn.u.output_tokens };
          else if (e.type === "content_block_start" && e.content_block.type !== "text") {
            prevText = false;
            if (e.content_block.type === "tool_use" || e.content_block.type === "server_tool_use") progress(TOOL_PROGRESS[e.content_block.name] ?? PROGRESS.start);
          } else if (e.type === "content_block_start" && e.content_block.type === "text") {
            // Text after a tool call or a new turn starts a new paragraph; consecutive text blocks (citations split
            // one answer into several) continue the same text.
            if (!prevText && run.text && !/\s$/.test(run.text)) {
              run.text += "\n\n";
              emit({ t: "text", d: "\n\n" });
            }
            prevText = true;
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
      collectWeb(msg.content, candidates, webSource);
      if (msg.stop_reason === "refusal") {
        run.outcome = "refusal";
        fail("refusal");
        return finish();
      }
      if (msg.stop_reason === "pause_turn") {
        // A long server-tool turn (web search with filtering): send it back as is and let the server continue.
        messages.push({ role: "assistant", content: msg.content as BetaMessageContentParam });
        continue;
      }
      const uses = msg.content.filter((b): b is Extract<BetaContentBlock, { type: "tool_use" }> => b.type === "tool_use");
      if (!uses.length || msg.stop_reason !== "tool_use" || last) break;
      messages.push({ role: "assistant", content: msg.content as BetaMessageContentParam });
      const results: BetaToolResultBlockParam[] = [];
      for (const u of uses) {
        run.toolNames.push(u.name.slice(0, 40));
        const allowed = tools.some((t) => t.name === u.name && !("type" in t));
        const r = allowed ? await runTool(u.name, u.input, ctx) : ({ ok: false, error: "unknown tool" } as const);
        if (!r.ok) {
          results.push({ type: "tool_result", tool_use_id: u.id, is_error: true, content: r.error });
          continue;
        }
        const sid = `s${run.sources.filter((x) => x.kind !== "web").length + 1}`;
        const source: AskSource = { id: sid, kind: "calc", name: r.name, at: r.at };
        run.sources.push(source);
        run.toolResults.push(r.result);
        candidates.push(...candidatesOf(sid, r.result));
        for (const pid of r.ids ?? []) positionsRead.add(pid);
        emit({ t: "source", source });
        if (r.action && !run.actions.some((a) => a.id === r.action!.id && a.act === r.action!.act)) {
          run.actions.push(r.action);
          emit({ t: "action", action: r.action });
        }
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
  // Positions to highlight on the board: the ones a scenario, cost or action was about; else all that were read.
  const focused = run.actions.map((a) => a.id);
  emit({
    t: "done", text: run.text, marks: run.guard.marks, sources: run.sources, estimate: run.guard.counts.estimate + run.guard.counts.unmatched > 0, left: pre.left,
    actions: run.actions, positions: focused.length ? focused : [...positionsRead],
  });
  return finish();
}

/** Web numbers the model saw: cited search snippets (text-block citations) and fetched pages, each with its URL. */
function collectWeb(content: BetaContentBlock[], out: Candidate[], source: (url: string, title?: string | null) => string) {
  for (const b of content) {
    if (b.type === "text" && b.citations) {
      for (const cit of b.citations) {
        if (cit.type === "web_search_result_location") out.push(...webCandidates(source(cit.url, cit.title), cit.url, cit.cited_text));
      }
    } else if (b.type === "web_fetch_tool_result") {
      const r = b.content as { type?: string; url?: string; content?: { title?: string | null; source?: { type?: string; data?: string } } };
      if (r?.type === "web_fetch_result" && r.url) {
        const sid = source(r.url, r.content?.title ?? null);
        if (r.content?.source?.type === "text" && typeof r.content.source.data === "string") out.push(...webCandidates(sid, r.url, r.content.source.data));
      }
    } else if ((b.type === "code_execution_tool_result" || b.type === "bash_code_execution_tool_result") && typeof (b.content as { stdout?: unknown })?.stdout === "string") {
      // Web search with dynamic filtering: the model reads the results through code it runs at Anthropic; what it
      // printed (titles, URLs, page text) is what it saw. Each number counts for the URL printed before it.
      webFromStdout((b.content as { stdout: string }).stdout, out, source);
    }
    // Search results without a citation or a printout are not listed: only what the model read counts.
  }
}

const URL_RE = /https?:\/\/[^\s"'\\)\]<>]+/g;
export function webFromStdout(stdout: string, out: Candidate[], source: (url: string, title?: string | null) => string) {
  const text = stdout.slice(0, 200_000);
  const hits = [...text.matchAll(URL_RE)];
  hits.forEach((m, i) => {
    const url = m[0].replace(/[.,;]+$/, "");
    const seg = text.slice(m.index! + m[0].length, i + 1 < hits.length ? hits[i + 1].index : text.length);
    const before = text.slice(i ? hits[i - 1].index! + hits[i - 1][0].length : 0, m.index);
    const title = /"title":\s*"([^"]{1,200})"[^{}]*$/.exec(before)?.[1] ?? null;
    out.push(...webCandidates(source(url, title), url, seg));
  });
}

function addUsage(run: AskRun, model: string, u: Usage) {
  run.costMicros += costMicros(model, u);
  run.usage.in += u.input_tokens ?? 0;
  run.usage.out += u.output_tokens ?? 0;
  run.usage.cr += u.cache_read_input_tokens ?? 0;
  run.usage.cw += u.cache_creation_input_tokens ?? 0;
  run.searches += u.server_tool_use?.web_search_requests ?? 0;
}

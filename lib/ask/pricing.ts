// What one Ask answer costs, from the API's own `usage` (micro-USD, rounded up). Anthropic list prices per million
// tokens, read 2026-12-10 (platform.claude.com pricing; liq-radar/research/2026-12-10-ask-plan.md §4). Haiku 5.5 is
// priced at its ≤ 100K-token prompt rate: an Ask prompt stays far below that (frozen prefix ~2K, ≤ 4 short turns).
// Claude Sonnet 5 appears only as the server-side fallback of a declined Sonnet 5.5 call.
import type { ModelKey } from "./config";
import { MODELS } from "./config";

interface Price { input: number; cacheWrite: number; cacheRead: number; output: number }
export const PRICES: Record<string, Price> = {
  "claude-haiku-5-5": { input: 0.1, cacheWrite: 0.125, cacheRead: 0.01, output: 0.5 },
  "claude-sonnet-5-5": { input: 2, cacheWrite: 2.5, cacheRead: 0.1, output: 10 },
  "claude-sonnet-5": { input: 2, cacheWrite: 2.5, cacheRead: 0.2, output: 10 },
};

/** Web search: $10 per 1,000 searches (web fetch and the code that filters search results cost tokens only). */
export const WEB_SEARCH_MICROS = 10_000;

export interface UsageLike {
  input_tokens: number;
  output_tokens: number;
  server_tool_use?: { web_search_requests?: number | null } | null;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  iterations?: ({ type: string; model?: string | null; input_tokens: number; output_tokens: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number } | object)[] | null;
}

const priceOf = (model: string | null | undefined, fallback: string): Price => PRICES[model ?? ""] ?? PRICES[fallback] ?? PRICES[MODELS.sonnet];
const part = (p: Price, u: { input_tokens: number; output_tokens: number; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null }) =>
  u.input_tokens * p.input + (u.cache_creation_input_tokens ?? 0) * p.cacheWrite + (u.cache_read_input_tokens ?? 0) * p.cacheRead + u.output_tokens * p.output;

/**
 * Cost of one Messages API response in micro-USD. With per-iteration usage (a server-side fallback ran), each
 * sampling iteration is priced at its own model; otherwise the top-level usage at `model`.
 */
export function costMicros(model: string, u: UsageLike): number {
  const its = (u.iterations ?? []).filter((x): x is { type: string; model?: string | null; input_tokens: number; output_tokens: number } => {
    const t = (x as { type?: string }).type;
    return (t === "message" || t === "fallback_message") && typeof (x as { input_tokens?: unknown }).input_tokens === "number";
  });
  // Micro-USD = tokens × ($ per million tokens), so the sum is already in micro-dollars.
  const micros = its.length ? its.reduce((s, it) => s + part(priceOf(it.model, model), it), 0) : part(priceOf(model, model), u);
  return Math.ceil(micros + (u.server_tool_use?.web_search_requests ?? 0) * WEB_SEARCH_MICROS);
}

/**
 * The most one question can cost on a model (the reservation taken before the model is called): maxIterations calls,
 * each at most INPUT_BOUND uncached input tokens written to cache and maxTokens of output.
 */
export const INPUT_BOUND = 10_000;
/** With web tools a call can carry search results and a fetched page (dynamic filtering keeps most of it out). */
export const WEB_INPUT_BOUND = 30_000;
export const WEB_SEARCHES = 2;
export function worstMicros(key: ModelKey, maxIterations: number, maxTokens: number, web = false): number {
  const p = PRICES[MODELS[key]];
  return Math.ceil(maxIterations * ((web ? WEB_INPUT_BOUND : INPUT_BOUND) * p.cacheWrite + maxTokens * p.output) + (web ? WEB_SEARCHES * WEB_SEARCH_MICROS : 0));
}

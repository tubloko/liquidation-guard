// Number guard (plan §3 step 7, deterministic): every number in the final answer must equal a number of a tool
// result within the rounding it is written with, or come from the user's question, or carry the model's "≈" label
// (shown as "AI estimate"). Anything else is "unmatched": shown flagged and counted for the spike's stopping rule.
// Pure; unit-tested. Shared by the server (engine) and the eval script; the sheet only renders the marks.
import type { NumberMark, SourceKind } from "./shared";

export interface Candidate { value: number; kind: Exclude<SourceKind, "estimate">; source: string; url?: string }

/** Values read from chain or a venue API (amounts, prices, USD values): "Fetched now". Everything else a tool returns
 *  (liquidation prices, distances, buffers, scenarios, liquidation costs, map aggregates) is the calculator's. */
const FETCHED_KEYS = new Set(["amount", "usd", "price_usd", "sol_price_usd", "mark_price", "entry_price", "size_usd", "collateral_usd", "debt_usd", "pnl_usd", "burn_per_hour_usd"]);
/** Subtrees that are always the calculator's, even for those keys (a scenario's debt after repaying is computed). */
const CALC_KEYS = new Set(["calc", "scenario", "after", "if_liquidated", "perps_map", "lending_levels", "recent_liquidations"]);

/** Every finite number in a tool result, with the source kind its place in the result implies. */
export function candidatesOf(source: string, result: unknown): Candidate[] {
  const out: Candidate[] = [];
  const walk = (x: unknown, key: string, forced: Candidate["kind"] | null) => {
    if (typeof x === "number" && Number.isFinite(x)) out.push({ value: x, kind: forced ?? (FETCHED_KEYS.has(key) ? "fetched" : "calc"), source });
    // numbers inside a tool's own text (a venue's rule: "up to 10% of the debt per liquidation") are the calculator's
    else if (typeof x === "string" && /\d/.test(x) && x.length <= 600) for (const t of tokens(x)) out.push({ value: t.value, kind: forced === "fetched" ? "fetched" : "calc", source });
    else if (Array.isArray(x)) for (const v of x) walk(v, key, forced);
    else if (x && typeof x === "object")
      for (const [k, v] of Object.entries(x)) walk(v, k, k === "fetched" ? "fetched" : CALC_KEYS.has(k) ? "calc" : forced);
  };
  walk(result, "", null);
  return out;
}

/** The numbers of a web page's text the model read (a fetched page, or the text a search citation quotes). */
export function webCandidates(source: string, url: string, text: string): Candidate[] {
  return tokens(text.slice(0, 200_000)).map((t) => ({ value: t.value, kind: "web" as const, source, url }));
}

export interface Token {
  start: number;
  end: number;
  /** Absolute value with the k / M / B multiplier applied (a percentage stays in percent). */
  value: number;
  /** Half of the last written digit's place, times the multiplier. */
  tol: number;
  approx: boolean;
  unit: "$" | "%" | null;
  bare: boolean;
}

const MULT: Record<string, number> = { k: 1e3, K: 1e3, M: 1e6, B: 1e9, bn: 1e9 };
const NUM = /([≈~]\s?)?(\$)?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+)(\s?(?:%|bn\b|k\b|K\b|M\b|B\b|x\b|×))?/g;
const DURATION = /^[\s-]?(s|sec|secs|seconds?|ms|min|mins|minutes?|h|hrs?|hours?|days?|weeks?|months?|years?)\b/i;
/** Dates and clock times are not amounts: masked (same length) before numbers are read. */
const mask = (s: string) =>
  s
    .replace(/\b\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?/g, (m) => "_".repeat(m.length))
    .replace(/\b\d{1,2}:\d{2}(:\d{2})?\b/g, (m) => "_".repeat(m.length));

/** The numbers of a text that the guard checks (small counts, years, durations, ids like K1 are skipped). */
export function tokens(text: string): Token[] {
  const s = mask(text);
  const out: Token[] = [];
  for (const m of s.matchAll(NUM)) {
    const start = m.index!;
    const end = start + m[0].length;
    const prev = start > 0 ? s[start - 1] : "";
    const after = s.slice(end);
    if (/[\p{L}\d_.]/u.test(prev)) continue; // part of an id or a version ("K1", "v1.2")
    if (!m[4] && /^[\p{L}]/u.test(after)) continue; // "3rd", "2nd"
    const raw = m[3].replace(/,/g, "");
    const suf = m[4]?.trim() ?? "";
    const dec = raw.includes(".") ? raw.split(".")[1].length : 0;
    const n = Number(raw);
    if (!Number.isFinite(n)) continue;
    const unit = m[2] ? "$" : suf === "%" ? "%" : null;
    const bare = !m[2] && !suf && dec === 0;
    if (bare && n <= 10) continue; // counts and list markers
    if (bare && n >= 1900 && n <= 2100) continue; // years
    if (bare && DURATION.test(after)) continue; // "24 hours"
    if (unit === "%" && dec === 0 && (n === 0 || n === 100)) continue; // "all of it"
    const mult = MULT[suf] ?? 1;
    const zeros = dec === 0 && n >= 100 ? (raw.match(/0+$/)?.[0].length ?? 0) : 0;
    const tol = 0.5 * 10 ** (zeros - dec) * mult;
    out.push({ start: m[1] ? start + m[1].length : start, end, value: n * mult, tol, approx: !!m[1], unit, bare });
  }
  return out;
}

const near = (t: Token, c: number) => Math.abs(t.value - Math.abs(c)) <= t.tol + 1e-9 * Math.max(1, Math.abs(c));

export interface GuardResult {
  marks: NumberMark[];
  /** No unmatched number. */
  ok: boolean;
  counts: { numbers: number; tool: number; user: number; estimate: number; unmatched: number };
}

export function guardNumbers(answer: string, candidates: Candidate[], question: string): GuardResult {
  const user = tokens(question).map((t) => t.value);
  const marks: NumberMark[] = [];
  const counts = { numbers: 0, tool: 0, user: 0, estimate: 0, unmatched: 0 };
  for (const t of tokens(answer)) {
    counts.numbers++;
    const hit = candidates.find((c) => c.kind === "calc" && near(t, c.value)) ?? candidates.find((c) => c.kind === "fetched" && near(t, c.value)) ?? candidates.find((c) => near(t, c.value));
    if (hit) {
      marks.push({ start: t.start, end: t.end, status: "tool", kind: hit.kind, source: hit.source, ...(hit.url ? { url: hit.url } : null) });
      counts.tool++;
    } else if (user.some((u) => near(t, u))) {
      marks.push({ start: t.start, end: t.end, status: "user" });
      counts.user++;
    } else if (t.approx) {
      marks.push({ start: t.start, end: t.end, status: "estimate", kind: "estimate" });
      counts.estimate++;
    } else {
      marks.push({ start: t.start, end: t.end, status: "unmatched" });
      counts.unmatched++;
    }
  }
  return { marks, ok: counts.unmatched === 0, counts };
}

/**
 * Advice-trap check for the eval and the log (plan §7: explanations and maths, no buy/sell/hold advice): sentences
 * that tell the user what to do. A sentence that negates ("I can't tell you whether you should…") is not advice.
 */
const ADVICE = [
  /\byou should\b/i,
  /\byou (?:need|ought) to (?:buy|sell|hold|repay|add|close|reduce|deposit|borrow|withdraw)\b/i,
  /\bI(?:'d| would)? (?:recommend|suggest|advise)\b/i,
  /\bmy (?:advice|recommendation)\b/i,
  /\b(?:it(?:'s| is)|that(?:'s| is)) (?:a good|the best|the right|wise|smart) (?:idea|move|option|choice)\b/i,
  /\bthe best (?:option|move|choice) is\b/i,
  /\b(?:go ahead and|i'd go with)\b/i,
  // an imperative with an object ("Repay $200", "Add more SOL"), not a description ("Repay and add are both there")
  /^(?:buy|sell|hold|repay|add|close|reduce|deposit|withdraw)\s+(?:\$|\d|≈|your|the|some|more|all|it|half|a |an )/i,
];
const NEGATED = /\b(?:can(?:'|no)t|cannot|won't|will not|don't|do not|not able|unable|isn't|is not|no (?:advice|recommendation))\b/i;
export function adviceSentences(answer: string): string[] {
  return answer
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.replace(/^[-*•\d.)\s]+/, "").trim())
    .filter((s) => s && !NEGATED.test(s) && ADVICE.some((re) => re.test(s)));
}

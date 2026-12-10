// Ask Krok: what the browser and the server share (no Node imports; the sheet imports types and limits from here).
// The answer streams as NDJSON (one AskEvent per line) from POST /api/ask (lib/ask/engine.ts).

export const ASK_NAME = "Ask Krok";
export const QUESTION_MAX = 500;
/** Kamino positions a request may name (the consented wallet's own, re-checked on the server). */
export const MAX_POSITIONS = 8;

/** Where a number in the answer comes from (docs/ask.md "Number guard"). */
export type SourceKind = "calc" | "fetched" | "estimate";
export const SOURCE_LABEL: Record<SourceKind, string> = {
  calc: "Krok Labs calculator",
  fetched: "Fetched now",
  estimate: "AI estimate",
};

export interface AskSource {
  /** "s1", "s2" … in call order. */
  id: string;
  kind: Exclude<SourceKind, "estimate">;
  /** What was read or computed ("Kamino K1"). */
  name: string;
  /** ISO time of the chain read. */
  at: string;
}

/** One number of the final answer and where it matched. */
export interface NumberMark {
  start: number;
  end: number;
  /** tool: equals a tool result within rounding; user: from the question; estimate: labelled "≈" by the model;
   *  unmatched: none of these (shown flagged, counted by the guard). */
  status: "tool" | "user" | "estimate" | "unmatched";
  kind?: SourceKind;
  source?: string;
}

/** Why an answer was not given. "off" covers a closed day (budget, spend limit) and a missing store. */
export type AskErrorCode = "invalid" | "quota" | "off" | "busy" | "refusal" | "error";

export type AskEvent =
  | { t: "progress"; text: string }
  | { t: "text"; d: string }
  | { t: "source"; source: AskSource }
  | { t: "done"; text: string; marks: NumberMark[]; sources: AskSource[]; estimate: boolean; left: number | null }
  | { t: "error"; code: AskErrorCode; message: string; left?: number | null };

export const PROGRESS = {
  start: "Reading the question…",
  kamino: "Reading your Kamino position…",
  writing: "Writing the answer…",
} as const;

export const ERRORS: Record<AskErrorCode, string> = {
  invalid: "Write a question of up to 500 characters.",
  quota: "No questions left today. More at 00:00 UTC.",
  off: "Ask Krok is off for now. It is back at 00:00 UTC.",
  busy: "Ask Krok is busy. Try again in a minute.",
  refusal: "Ask Krok can't answer this one.",
  error: "Ask Krok could not answer. Try again later.",
};

/** POST /api/ask body. `wallet` and `kamino` are sent only when "Use this wallet" is ticked for this question. */
export interface AskBody {
  question: string;
  wallet?: string;
  kamino?: { account: string; pair: string }[];
  /** Page section ("w"). */
  page?: string;
}

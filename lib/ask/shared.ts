// Ask Krok: what the browser and the server share (no Node imports; the sheet imports types and limits from here).
// The answer streams as NDJSON (one AskEvent per line) from POST /api/ask (lib/ask/engine.ts).

export const ASK_NAME = "Ask Krok";
export const QUESTION_MAX = 500;
/** Kamino positions a request may name (the consented wallet's own, re-checked on the server). */
export const MAX_POSITIONS = 8;

/** Where a number in the answer comes from (docs/ask.md "Number guard"). "web": a page found or fetched now. */
export type SourceKind = "calc" | "fetched" | "web" | "estimate";
export const SOURCE_LABEL: Record<SourceKind, string> = {
  calc: "Krok Labs calculator",
  fetched: "Fetched now",
  web: "From the web",
  estimate: "AI estimate",
};

export interface AskSource {
  /** "s1", "s2" … tool calls in order; "w1", "w2" … web pages. */
  id: string;
  kind: Exclude<SourceKind, "estimate">;
  /** What was read or computed ("Kamino L1"), or the page title / domain. */
  name: string;
  /** ISO time of the read. */
  at: string;
  /** Web sources: the page. */
  url?: string;
}

/** A button under the answer that opens OUR action sheet for a position (propose_action); the user signs there. */
export interface AskAction {
  /** P1 / L1 as in the answer. */
  label: string;
  /** Venue position id; the board row is "<wallet>|<id>". */
  id: string;
  act: "repay" | "add";
  venue: string;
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
  /** Web numbers: the page they came from. */
  url?: string;
}

/** Why an answer was not given. "off" covers a closed day (budget, spend limit) and a missing store. */
export type AskErrorCode = "invalid" | "quota" | "off" | "busy" | "refusal" | "error";

export type AskEvent =
  | { t: "progress"; text: string }
  | { t: "text"; d: string }
  | { t: "source"; source: AskSource }
  | { t: "action"; action: AskAction }
  | { t: "done"; text: string; marks: NumberMark[]; sources: AskSource[]; estimate: boolean; left: number | null; actions?: AskAction[]; positions?: string[] }
  | { t: "error"; code: AskErrorCode; message: string; left?: number | null };

export const PROGRESS = {
  start: "Reading the question…",
  kamino: "Reading your Kamino position…",
  positions: "Reading your positions…",
  scenario: "Working out the scenario…",
  market: "Reading the liquidation map…",
  search: "Searching the web…",
  fetch: "Reading a page…",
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
  /** The position a card's ✦ asked about (venue id), sent only with the wallet. */
  focus?: string;
  /** Page section ("w"). */
  page?: string;
}

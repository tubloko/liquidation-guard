// Ask Krok's words that more than one Ask component shows, and the "ask now" event. Tiny: the home page line imports it.
import { ASK_OPEN_EVENT } from "@/lib/ask/bus";
/** The field's placeholder and the home page line: what Ask answers (crypto and DeFi, the user's positions, markets). */
export const ASK_PLACEHOLDER = "Ask anything about DeFi, your positions or the market";
/** localStorage: set once the panel was opened; until then the header entry shows its "New" cue. */
export const ASK_SEEN_KEY = "lg:ask:seen";

/** What the open event carries when the question should be sent at once (the home page line); the bus type has no such field. */
export interface AskOpenNow {
  question: string;
  /** Send through the panel's own send path as soon as it mounts. */
  send: true;
}
/** Open the Ask panel with this question and send it there (lib/ask/bus ASK_OPEN_EVENT; AskEntry passes the detail on). */
export function askNow(question: string) {
  window.dispatchEvent(new CustomEvent<AskOpenNow>(ASK_OPEN_EVENT, { detail: { question, send: true } }));
}

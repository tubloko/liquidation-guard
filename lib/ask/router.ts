// Which model answers (plan §3 step 4): simple questions → Haiku 5.5, complex or tool-heavy ones → Sonnet 5.5, inside
// the $1/day cap (from 80 % of it Haiku only, without web tools). Deterministic rules instead of a router model call:
// no extra latency or cost, the same answer every time, and unit-tested; the eval records every route it took.
//   web      no wallet shared and the question needs facts that change (prices, rates, news, launches): Sonnet with
//            web_search / web_fetch (web tools never run with wallet data, and only Sonnet 5.5 is used with them)
//   complex  a wallet scenario or comparison (repay / deposit / target buffer / what if / several positions),
//            several questions in one, or a long question: Sonnet
//   simple   the rest (definitions, how a protocol works, one number of one position, off-topic): Haiku
import type { ModelKey } from "./config";

export interface Route {
  model: ModelKey;
  web: boolean;
  why: "web" | "complex" | "simple";
}

const TIME_SENSITIVE = /\b(today|tonight|now|right now|current(ly)?|latest|recent(ly)?|this (week|month|year)|yesterday|last (week|month|24 ?h)|news|announced|launch(ed|es)?|listed|delist|hack(ed)?|exploit(ed)?|upgrade|governance|vote|proposal|apy|apr|interest rate|borrow rate|supply rate|funding rate|tvl|market cap|volume|price of|how much is|trading at|airdrop|points|season|fees? (on|at|for)|2026|2027)\b/i;
const SCENARIO = /\b(repay(ing)?|deposit(ing)?|add(ing)? (collateral|margin|more)|top(ping)? up|reduc(e|ing)|clos(e|ing)|what if|if i|if sol|if (btc|eth|the price)|compare|which (one|position|of)|all (my|of my)|each of|every position|target|buffer to|to reach|how much (should|do i need|would i need|to)|break ?even|scenario|both)\b/i;

export function routeQuestion(question: string, o: { wallet: boolean }): Route {
  const q = question.trim();
  if (!o.wallet && TIME_SENSITIVE.test(q)) return { model: "sonnet", web: true, why: "web" };
  const several = (q.match(/\?/g) ?? []).length >= 2;
  if ((o.wallet && SCENARIO.test(q)) || several || q.length > 240) return { model: "sonnet", web: false, why: "complex" };
  return { model: "haiku", web: false, why: "simple" };
}

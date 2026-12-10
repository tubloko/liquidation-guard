// What the question log keeps of a question (owner 2026-12-10: 90 days, scrubbed as in plan §3): the text, at most
// 500 characters, with wallet / account addresses, transaction signatures, e-mails, URLs and long digit strings
// replaced by placeholders. Also a normalised form for counting repeats, and a topic from a fixed list (the plan's
// router is skipped in the spike; this keyword rule costs nothing and gives the owner view its topic counts).
import { QUESTION_MAX } from "./shared";

export function scrubQuestion(q: string): string {
  return q
    .slice(0, QUESTION_MAX * 2)
    .replace(/https?:\/\/\S+/gi, "[url]")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]")
    .replace(/\b0x[0-9a-fA-F]{40}\b/g, "[address]")
    .replace(/[1-9A-HJ-NP-Za-km-z]{32,}/g, "[address]")
    .replace(/\d{8,}/g, "[number]")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, QUESTION_MAX);
}

/** Lower case, numbers as "#", punctuation dropped: "How far can SOL drop before $200…" and the same with $300 count together. */
export function normalizeQuestion(scrubbed: string): string {
  return scrubbed
    .toLowerCase()
    .replace(/\[(url|email|address|number)\]/g, "$1")
    .replace(/[$€£]?\d[\d,.]*\s?(%|k|m|usd|usdc|sol)?/g, "#")
    .replace(/[^\p{L}\p{N}#\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}

export const TOPICS = ["liq-price", "repay-add", "reduce", "fees-penalty", "protocol-rules", "market-map", "markets-news", "defi-general", "other"] as const;
export type Topic = (typeof TOPICS)[number];

const RULES: [Topic, RegExp][] = [
  ["repay-add", /\b(repay\w*|pay(ing)? (back|off)|add(ing)? (more )?(collateral|margin)|deposit\w*|top(ping)?[ -]up)\b/i],
  ["reduce", /\b(reduc\w*|clos(e|ing)|partial\w*|cut(ting)? (the |my )?position|deleverag\w*)\b/i],
  ["fees-penalty", /\b(fee|fees|penalt\w*|bonus|cost of liquidation|funding|borrow rate|interest)\b/i],
  ["liq-price", /\b(liquidat\w*|liq\.? price|how (far|much)|drop|fall|buffer|distance|health|ltv)\b/i],
  ["market-map", /\b(map|walls?|market|open interest|cascade|heatmap)\b/i],
  ["protocol-rules", /\b(kamino|marginfi|jupiter|phoenix|hyperliquid|gmtrade|elevation|threshold|oracle)\b/i],
  ["markets-news", /\b(price|news|today|latest|apy|apr|tvl|launch\w*|hack\w*|airdrop|etf|rally|crash)\b/i],
  ["defi-general", /\b(defi|lend\w*|borrow\w*|perp\w*|leverage|collateral|amm|liquidity|stablecoin|staking|lst|yield|wallet|solana|ethereum|bitcoin|token)\b/i],
];
export function topicOf(q: string): Topic {
  for (const [t, re] of RULES) if (re.test(q)) return t;
  return "other";
}

// POST /api/ask body check (pure). The wallet (Solana, or a lowercase Hyperliquid 0x account) and the position a card
// asked about come only when "Use this wallet" is ticked for this question; the server reads the wallet's positions
// itself. `kamino` is the panel's older hint list, still accepted and checked.
import { SOLANA_ADDRESS, WALLET_ADDRESS } from "../address";
import { isPositionId } from "../alerts/deeplink";
import type { AskInput } from "./engine";
import { MAX_POSITIONS, QUESTION_MAX } from "./shared";

export const BODY_MAX = 4096;

export function parseAskBody(raw: string): AskInput | null {
  let b: unknown;
  try {
    b = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!b || typeof b !== "object" || Array.isArray(b)) return null;
  const o = b as Record<string, unknown>;
  if (typeof o.question !== "string") return null;
  const question = o.question.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ").trim();
  if (!question || question.length > QUESTION_MAX) return null;
  const page = typeof o.page === "string" && /^[a-z]{1,12}$/.test(o.page) ? o.page : "w";
  if (o.wallet === undefined || o.wallet === null) return { question, wallet: null, kamino: null, page };
  if (typeof o.wallet !== "string" || !WALLET_ADDRESS.test(o.wallet)) return null;
  const list = o.kamino ?? [];
  if (!Array.isArray(list) || list.length > MAX_POSITIONS) return null;
  const kamino: { account: string; pair: string }[] = [];
  for (const k of list) {
    if (!k || typeof k !== "object") return null;
    const { account, pair } = k as Record<string, unknown>;
    if (typeof account !== "string" || !SOLANA_ADDRESS.test(account)) return null;
    const p = typeof pair === "string" && /^[\w .\/+-]{0,40}$/.test(pair) ? pair.trim() : "";
    if (!kamino.some((x) => x.account === account)) kamino.push({ account, pair: p });
  }
  const focus = isPositionId(o.focus) ? o.focus : null;
  return { question, wallet: o.wallet, kamino, page, focus };
}

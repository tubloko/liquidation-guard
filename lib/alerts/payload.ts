// Telegram start payload (the subscribe link t.me/<bot>?start=<payload>), kept apart from the worker so the browser
// bundle (components/alerts/TelegramSubscribe.tsx) does not pull in lib/alerts/telegram.ts.
/** `<wallet>_<threshold in bps>`, or `<wallet>_a` for each protocol's default line: ≤ 64 chars, Telegram's allowed
 *  start-parameter charset [A-Za-z0-9_-]. The wallet is a Solana address or a Hyperliquid account (0x + 40 hex,
 *  lowercased on parse: one subscription per account whatever case the link used). */
export function startPayload(wallet: string, pct: number | null): string {
  return pct === null ? `${wallet}_a` : `${wallet}_${Math.round(Math.min(50, Math.max(0.5, pct)) * 100)}`;
}
export function parseStartPayload(s: string): { wallet: string; threshold: number | null } | null {
  const m = /^([1-9A-HJ-NP-Za-km-z]{32,44}|0x[0-9a-fA-F]{40})_(\d{1,4}|a)$/.exec(s.trim());
  if (!m) return null;
  const wallet = m[1].startsWith("0x") ? m[1].toLowerCase() : m[1];
  if (m[2] === "a") return { wallet, threshold: null };
  const bps = Number(m[2]);
  if (bps < 50 || bps > 5000) return null;
  return { wallet, threshold: bps / 10_000 };
}

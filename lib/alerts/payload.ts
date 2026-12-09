// Telegram start payload (the subscribe link t.me/<bot>?start=<payload>), kept apart from the worker so the browser
// bundle (components/alerts/TelegramSubscribe.tsx) does not pull in lib/alerts/telegram.ts.
/** `<wallet>_<threshold in bps>`, or `<wallet>_a` for each protocol's default line: ≤ 64 chars, Telegram's allowed
 *  start-parameter charset [A-Za-z0-9_-]. */
export function startPayload(wallet: string, pct: number | null): string {
  return pct === null ? `${wallet}_a` : `${wallet}_${Math.round(Math.min(50, Math.max(0.5, pct)) * 100)}`;
}
export function parseStartPayload(s: string): { wallet: string; threshold: number | null } | null {
  const m = /^([1-9A-HJ-NP-Za-km-z]{32,44})_(\d{1,4}|a)$/.exec(s.trim());
  if (!m) return null;
  if (m[2] === "a") return { wallet: m[1], threshold: null };
  const bps = Number(m[2]);
  if (bps < 50 || bps > 5000) return null;
  return { wallet: m[1], threshold: bps / 10_000 };
}

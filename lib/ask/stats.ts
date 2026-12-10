// The owner's Ask view (GET /api/stats/ask, behind STATS_TOKEN): what people ask (top normalised questions, topics),
// how it went (outcomes incl. refusals, quota / budget refusals and Anthropic spend-limit stops), what it cost per day
// and per answer, the number guard and the advice check, latency. Reads the day logs (one LRANGE per day, one round
// trip) that lib/ask/engine.ts appends; each day log expires after the retention (90 days), so nothing older exists.
import { dayId, logKey, usdKey } from "./quota";
import type { LogEntry, Outcome } from "./engine";
import type { AskStore } from "./store";

const DAY_MS = 86_400_000;
const pct = (xs: number[], p: number) => {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] : null;
};
const count = <T extends string>(xs: T[]) => Object.fromEntries([...new Set(xs)].map((k) => [k, xs.filter((x) => x === k).length])) as Record<T, number>;
const usd = (micros: number) => Math.round(micros) / 1e6;

export interface AskDay {
  date: string;
  questions: number;
  answered: number;
  outcomes: Partial<Record<Outcome, number>>;
  /** Sum of the logged costs. */
  usd: number;
  usdPerAnswer: number | null;
  /** The day's $ counter as the caps see it (includes running reservations; a spend-limit stop pushes it past the cap). */
  capCounterUsd: number | null;
  spendLimitStops: number;
}

export async function askStats(store: AskStore, now: number, days = 7) {
  const n = Math.max(1, Math.min(90, Math.floor(days)));
  const ids = Array.from({ length: n }, (_, i) => dayId(now - i * DAY_MS));
  const res = await store.pipeline([...ids.map((d) => ["LRANGE", logKey(d), 0, -1]), ...ids.slice(0, 8).map((d) => ["GET", usdKey(d)])]);
  const all: LogEntry[] = [];
  const perDay: AskDay[] = ids.map((date, i) => {
    const raw = Array.isArray(res[i]) ? (res[i] as unknown[]) : [];
    const es = raw.flatMap((x) => {
      try {
        const e = JSON.parse(String(x)) as LogEntry;
        return e && e.v === 1 ? [e] : [];
      } catch {
        return [];
      }
    });
    all.push(...es);
    const answered = es.filter((e) => e.out === "answered");
    const spent = es.reduce((s, e) => s + (e.usd || 0), 0);
    const counter = i < 8 && res[n + i] !== null && res[n + i] !== undefined ? Number(res[n + i]) : null;
    return {
      date,
      questions: es.length,
      answered: answered.length,
      outcomes: count(es.map((e) => e.out)),
      usd: usd(spent),
      usdPerAnswer: answered.length ? usd(spent / answered.length) : null,
      capCounterUsd: counter !== null && Number.isFinite(counter) ? usd(counter) : null,
      spendLimitStops: es.filter((e) => e.out === "spend_limit").length,
    };
  });
  const answered = all.filter((e) => e.out === "answered");
  const byQ = new Map<string, { n: number; example: string; topic: string }>();
  for (const e of all) {
    const k = e.qn || e.q;
    const cur = byQ.get(k);
    byQ.set(k, { n: (cur?.n ?? 0) + 1, example: cur?.example ?? e.q, topic: e.topic });
  }
  return {
    version: 1,
    generatedAt: new Date(now).toISOString(),
    note: "UTC days, newest first. Questions are scrubbed (no addresses, e-mails, URLs, long numbers); answers, IPs and wallets are never stored. Logs expire 90 days after their day.",
    days: perDay,
    totals: {
      questions: all.length,
      answered: answered.length,
      outcomes: count(all.map((e) => e.out)),
      refusals: all.filter((e) => e.out === "refusal").length,
      spendLimitStops: all.filter((e) => e.out === "spend_limit").length,
      usd: usd(all.reduce((s, e) => s + (e.usd || 0), 0)),
      usdPerAnswer: answered.length ? usd(answered.reduce((s, e) => s + e.usd, 0) / answered.length) : null,
      models: count(answered.map((e) => e.model ?? "none")),
      who: count(all.map((e) => e.who)),
      walletShared: all.filter((e) => e.wallet).length,
      topics: count(all.map((e) => e.topic)),
      guard: { answers: answered.filter((e) => e.guard).length, withUnmatched: answered.filter((e) => (e.guard?.un ?? 0) > 0).length, estimates: answered.reduce((s, e) => s + (e.guard?.est ?? 0), 0) },
      adviceFlagged: answered.filter((e) => (e.advice ?? 0) > 0).length,
      latencyMs: { p50: pct(answered.map((e) => e.ms), 50), p95: pct(answered.map((e) => e.ms), 95), firstProgressP95: pct(answered.map((e) => e.ttfp ?? NaN), 95) },
    },
    topQuestions: [...byQ.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 30).map(([normalised, v]) => ({ count: v.n, topic: v.topic, example: v.example, normalised })),
  };
}

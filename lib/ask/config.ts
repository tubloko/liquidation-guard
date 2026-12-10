// Ask Krok configuration from the environment. OFF unless ASK_ENABLED is "on" (or "1" / "true") AND an Anthropic key
// AND a Redis REST store are present: without the store the caps cannot be enforced, so Ask stays off (fail closed).
// The owner set ANTHROPIC_API_KEY on every Vercel environment, so the flag alone decides whether the model is called.
// Local development only (`next dev`, NODE_ENV=development, not on Vercel): without a Redis store Ask runs on an
// in-memory store (caps and log in the process, lost on restart). Production and preview builds run with
// NODE_ENV=production and VERCEL=1, so that path cannot be taken there (test/ask.test.ts).
import { createHash } from "node:crypto";

export const MODELS = { haiku: "claude-haiku-5-5", sonnet: "claude-sonnet-5-5" } as const;
export type ModelKey = keyof typeof MODELS;

export interface AskConfig {
  /** Daily $ cap for all of Ask (micro-USD). Owner 2026-12-10: $1/day. */
  dailyMicros: number;
  /** Share of the daily cap after which only Haiku answers. Owner: 80 %. */
  degradeAt: number;
  /** Questions per day per network without login / per account after login. Owner: 1 / 5. */
  anonPerDay: number;
  userPerDay: number;
  /** All questions per day (keeps the shared store's command budget safe; plan §5). */
  globalPerDay: number;
  /** "auto": Sonnet below degradeAt, then Haiku. "haiku": Haiku only. */
  model: "auto" | "haiku";
  maxIterations: number;
  maxTokens: number;
  /** Question log retention in days. Owner: 90. */
  logDays: number;
}

export const DEFAULT_CONFIG: AskConfig = {
  dailyMicros: 1_000_000,
  degradeAt: 0.8,
  anonPerDay: 1,
  userPerDay: 5,
  globalPerDay: 300,
  model: "auto",
  maxIterations: 4,
  maxTokens: 2000,
  logDays: 90,
};

export interface AskEnv {
  /** null: the local development store (see devStoreAllowed). */
  redis: { url: string; token: string } | null;
  salt: string;
  config: AskConfig;
}

/** The Ask store's REST URL + token (ASK_REDIS_REST_* when set, else the shared UPSTASH_REDIS_REST_*), flag or not. */
export function askRedisEnv(env: Record<string, string | undefined>): { url: string; token: string } | null {
  const own = env.ASK_REDIS_REST_URL?.trim() && env.ASK_REDIS_REST_TOKEN?.trim();
  const url = (own ? env.ASK_REDIS_REST_URL : env.UPSTASH_REDIS_REST_URL)?.trim().replace(/\/+$/, "");
  const token = (own ? env.ASK_REDIS_REST_TOKEN : env.UPSTASH_REDIS_REST_TOKEN)?.trim();
  return url && token && /^https:\/\//.test(url) ? { url, token } : null;
}

/** The in-memory store is allowed only under `next dev` on a machine that is not a Vercel build or function. */
export const devStoreAllowed = (env: Record<string, string | undefined>) => env.NODE_ENV === "development" && !env.VERCEL && !env.VERCEL_ENV && !env.VERCEL_URL;

const on = (v?: string) => /^(on|1|true|yes)$/i.test(v?.trim() ?? "");
const num = (v: string | undefined, d: number, min: number, max: number) => {
  const n = Number(v);
  return v !== undefined && v.trim() !== "" && Number.isFinite(n) && n >= min && n <= max ? n : d;
};

/**
 * The Ask settings, or null (Ask off: /api/ask answers 404 and the page shows no Ask button).
 * Store: ASK_REDIS_REST_URL / _TOKEN when set, else the shared UPSTASH_REDIS_REST_* (owner 2026-12-10: one database).
 */
export function askEnv(env: Record<string, string | undefined>): AskEnv | null {
  if (!on(env.ASK_ENABLED)) return null;
  if (!env.ANTHROPIC_API_KEY?.trim()) return null;
  const store = askRedisEnv(env);
  const token = store?.token;
  if (!store && !devStoreAllowed(env)) return null;
  const salt = env.ASK_SALT?.trim() || createHash("sha256").update(`ask-salt\n${token ?? "local-dev"}`).digest("hex");
  return {
    redis: store,
    salt,
    config: {
      ...DEFAULT_CONFIG,
      dailyMicros: Math.round(num(env.ASK_DAILY_USD, 1, 0, 20) * 1e6),
      anonPerDay: num(env.ASK_ANON_PER_DAY, DEFAULT_CONFIG.anonPerDay, 0, 20),
      userPerDay: num(env.ASK_USER_PER_DAY, DEFAULT_CONFIG.userPerDay, 0, 50),
      globalPerDay: num(env.ASK_GLOBAL_PER_DAY, DEFAULT_CONFIG.globalPerDay, 0, 2000),
      model: env.ASK_MODEL?.trim().toLowerCase() === "haiku" ? "haiku" : "auto",
    },
  };
}

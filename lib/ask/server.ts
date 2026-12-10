// Server-only wiring shared by /api/ask and /api/auth: the store for an Ask env (Upstash REST, or the in-memory store
// under `next dev` without Redis: lib/ask/config.ts devStoreAllowed) and the one sign-in instance per process.
import { upstashMetricsStore } from "../metrics/metrics";
import { authEnv } from "../auth/config";
import { createAuth, type Auth } from "../auth/auth";
import type { AskEnv } from "./config";
import { memoryStore, type AskStore } from "./store";

let devStore: AskStore | null = null;
export const askStoreFor = (env: AskEnv): AskStore => (env.redis ? upstashMetricsStore(env.redis.url, env.redis.token) : (devStore ??= memoryStore()));

let cached: { key: string; auth: Auth } | null = null;
/** The Better Auth instance for this process's environment, or null when sign-in is off. */
export function getAuth(env: Record<string, string | undefined> = process.env): Auth | null {
  const a = authEnv(env);
  if (!a) return null;
  const key = JSON.stringify([a.secret.length, a.baseURL, !!a.google, !!a.email, a.ask.redis?.url ?? "dev"]);
  if (cached?.key !== key) cached = { key, auth: createAuth(a, askStoreFor(a.ask), env) };
  return cached.auth;
}

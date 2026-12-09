// POST /api/feedback — the Feedback dialog (components/feedback/). Logic and limits: lib/feedback/feedback.ts.
// Order: configured? (503 "unconfigured" when neither Telegram nor Redis is set) → same-site origin → per-instance
// token bucket per IP subject → 8 KB body cap → JSON → handleFeedback (honeypot, validation, Redis windows, sinks).
// Never logs message bodies, contacts, IPs or tokens.
import { allowedOrigins, clientIp, isAllowedOrigin, readCapped, requestOrigin, TokenBucket } from "@/lib/rpc/edgeGuard";
import { ipKey, ipSubject } from "@/lib/waitlist/waitlist";
import { feedbackEnv, feedbackSender, handleFeedback, RATE_LIMIT, RATE_WINDOW_S, upstashFeedbackStore } from "@/lib/feedback/feedback";
import { MAX_BODY_BYTES, type FeedbackCode } from "@/lib/feedback/shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };
// Per serverless instance: RATE_LIMIT submissions at once, refilled at RATE_LIMIT per hour. Without Redis this is the
// only limit (best effort: instances do not share it).
const bucket = new TokenBucket(RATE_LIMIT, RATE_LIMIT / RATE_WINDOW_S);

const fail = (status: number, code: FeedbackCode, error: string, headers: Record<string, string> = {}) =>
  Response.json({ ok: false, code, error }, { status, headers: { ...NO_STORE, ...headers } });

export async function POST(req: Request): Promise<Response> {
  const env = feedbackEnv(process.env);
  if (!env.telegram && !env.redis) return fail(503, "unconfigured", "Feedback is not set up on this deployment.");
  const origin = requestOrigin(req.headers);
  if (!origin || !isAllowedOrigin(origin, allowedOrigins(process.env))) return fail(403, "origin", "Origin not allowed.");
  const ip = ipSubject(clientIp(req.headers));
  const ipHash = ipKey(ip, env.salt);
  const wait = bucket.take(ipHash, 1, Date.now());
  if (wait) return fail(429, "rate_limited", "Too many messages from this network. Try again in an hour.", { "retry-after": String(wait) });
  const raw = await readCapped(req, MAX_BODY_BYTES);
  if (raw === null) return fail(413, "too_large", "Message too long.");
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return fail(400, "invalid", "Invalid request.");
  }
  const sha = process.env.VERCEL_GIT_COMMIT_SHA?.trim();
  const r = await handleFeedback(body, {
    send: env.telegram ? feedbackSender(env.telegram.botToken, env.telegram.chatId) : undefined,
    store: env.redis ? upstashFeedbackStore(env.redis.url, env.redis.token) : undefined,
    ipHash,
    now: Date.now(),
    commit: sha && /^[0-9a-f]{7,40}$/i.test(sha) ? sha.slice(0, 7) : null,
  });
  return Response.json(r.body, { status: r.status, headers: NO_STORE });
}

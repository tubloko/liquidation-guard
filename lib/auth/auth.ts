// Better Auth for Ask Krok's sign-in (better-auth 1.7.30, MIT; docs/ask.md "Login"). No database and no user table:
//   - sessions live only in an encrypted cookie (JWE cookie cache, 30 days, never refreshed from a store);
//   - the one thing kept server-side is a login code (e-mail sign-in), 5 minutes, in the Ask store under
//     "auth:v1:verification:*" (Better Auth's secondaryStorage, restricted to verification keys: session keys are
//     dropped, so no session, user or account is ever written to Redis);
//   - Google's OAuth state rides in a cookie; Better Auth's own user / account rows stay in a per-process memory
//     adapter that nothing reads after the cookie is set.
// Store commands: Google sign-in 0; e-mail sign-in ~5 (code SET + daily mail counter 2, then GET + GETDEL); a session
// check (Ask's quota identity) 0. Rate limits: Better Auth's in memory, plus a site-wide daily cap on login e-mails.
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { emailOTP } from "better-auth/plugins/email-otp";
import { allowedOrigins, isAllowedOrigin, requestOrigin } from "../rpc/edgeGuard";
import type { AskStore } from "../ask/store";
import { dayId } from "../ask/quota";
import type { AuthEnv } from "./config";

const DAY_S = 86_400;
export const SESSION_S = 30 * DAY_S;
export const CODE_S = 300;
const PREFIX = "auth:v1:";
export const mailKey = (day: string) => `${PREFIX}mail:${day}`;

type Secondary = NonNullable<BetterAuthOptions["secondaryStorage"]>;

/** Better Auth's secondaryStorage over the Ask store, for login codes only (`verification:*`); everything else is dropped. */
export function verificationStorage(store: AskStore): Secondary {
  const ok = (k: string) => k.startsWith("verification:");
  const counts = new Map<string, { n: number; until: number }>();
  const one = async (cmd: (string | number)[]) => (await store.pipeline([cmd]))[0];
  return {
    get: async (k) => (ok(k) ? ((await one(["GET", PREFIX + k])) as string | null) : null),
    set: async (k, v, ttl) => {
      if (ok(k)) await one(["SET", PREFIX + k, v, "EX", Math.max(1, Math.min(ttl ?? CODE_S, CODE_S * 2))]);
    },
    delete: async (k) => {
      if (ok(k)) await one(["DEL", PREFIX + k]);
    },
    getAndDelete: async (k) => (ok(k) ? ((await one(["GETDEL", PREFIX + k])) as string | null) : null),
    // Only Better Auth's secondary-storage rate limiter calls this; the limiter here runs in memory, so a local count.
    increment: (k, ttl) => {
      const now = Date.now();
      const e = counts.get(k);
      const next = e && e.until > now ? { n: e.n + 1, until: e.until } : { n: 1, until: now + ttl * 1000 };
      if (counts.size > 5000) counts.clear();
      counts.set(k, next);
      return next.n;
    },
  };
}

/** Sends a login code with Resend's REST API (no SDK); under `next dev` without a key, prints it to the console. */
export async function sendCode(env: AuthEnv, store: AskStore, email: string, otp: string, now = Date.now(), fetchImpl: typeof fetch = fetch): Promise<void> {
  const day = dayId(now);
  const [, n] = await store.pipeline([["SET", mailKey(day), "0", "EX", 2 * DAY_S, "NX"], ["INCR", mailKey(day)]]);
  if (Number(n) > env.mailPerDay) throw new Error("login e-mails are used up for today");
  if (!env.email?.resendKey) {
    console.log(`[ask login, local only] code for ${email}: ${otp}`);
    return;
  }
  const r = await fetchImpl("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${env.email.resendKey}`, "content-type": "application/json" },
    body: JSON.stringify({
      from: env.email.from,
      to: [email],
      subject: `Your Krok Labs code: ${otp}`,
      text: `Your Krok Labs sign-in code is ${otp}. It works for 5 minutes.\n\nIf you did not ask for it, ignore this e-mail.`,
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error(`login e-mail not sent (HTTP ${r.status})`);
}

const hostOf = (o: string) => o.replace(/^https?:\/\//, "");

export function authOptions(env: AuthEnv, store: AskStore, procEnv: Record<string, string | undefined> = process.env): BetterAuthOptions {
  const origins = [...allowedOrigins(procEnv)];
  const local = ["localhost:*", "127.0.0.1:*"];
  return {
    appName: "Krok Labs",
    secret: env.secret,
    baseURL: env.baseURL ?? { allowedHosts: [...origins.map(hostOf), ...local, "solana-liquidation-guard-*.vercel.app"] },
    basePath: "/api/auth",
    trustedOrigins: [...origins, "http://localhost:*", "http://127.0.0.1:*", "https://solana-liquidation-guard-*.vercel.app"],
    secondaryStorage: verificationStorage(store),
    session: {
      expiresIn: SESSION_S,
      updateAge: SESSION_S,
      disableSessionRefresh: true,
      cookieCache: { enabled: true, strategy: "jwe", maxAge: SESSION_S },
    },
    account: { storeAccountCookie: false, storeStateStrategy: "cookie" },
    verification: { storeInDatabase: false },
    rateLimit: { enabled: true, storage: "memory", window: 60, max: 30 },
    telemetry: { enabled: false },
    // Secure (HTTPS-only) cookies everywhere except `next dev` on http://localhost.
    advanced: { cookiePrefix: "krok", useSecureCookies: procEnv.NODE_ENV !== "development" },
    socialProviders: env.google ? { google: { clientId: env.google.clientId, clientSecret: env.google.clientSecret, disableDefaultScope: true, scope: ["openid", "email"] } } : {},
    plugins: env.email
      ? [
          emailOTP({
            otpLength: 6,
            expiresIn: CODE_S,
            allowedAttempts: 3,
            storeOTP: "hashed",
            rateLimit: { window: 60, max: 3 },
            sendVerificationOTP: async ({ email, otp, type }) => {
              if (type !== "sign-in") throw new Error("only sign-in codes are sent");
              await sendCode(env, store, email, otp);
            },
          }),
        ]
      : [],
  };
}

export type Auth = ReturnType<typeof betterAuth>;
export const createAuth = (env: AuthEnv, store: AskStore, procEnv?: Record<string, string | undefined>): Auth => betterAuth(authOptions(env, store, procEnv)) as unknown as Auth;

/** The signed-in, verified e-mail of a request (0 store commands: the session is read from its encrypted cookie). */
export async function verifiedEmail(auth: Auth, headers: Headers): Promise<string | null> {
  const s = await auth.api.getSession({ headers }).catch(() => null);
  const u = s?.user as { email?: string; emailVerified?: boolean } | undefined;
  return u?.email && u.emailVerified ? u.email.toLowerCase() : null;
}

const NO_STORE = { "cache-control": "no-store" };
/**
 * /api/auth/*: 404 while sign-in is off; a POST must come from one of our pages (same check as /api/ask, so another
 * site cannot make us send login e-mails); GET (Google's redirect back) goes straight to Better Auth.
 */
export async function handleAuth(req: Request, auth: Auth | null, procEnv: Record<string, string | undefined> = process.env): Promise<Response> {
  if (!auth) return Response.json({ error: "not found" }, { status: 404, headers: NO_STORE });
  if (req.method !== "GET") {
    const o = requestOrigin(req.headers);
    if (!o || !isAllowedOrigin(o, allowedOrigins(procEnv))) return Response.json({ error: "origin not allowed" }, { status: 403, headers: NO_STORE });
  }
  return auth.handler(req);
}

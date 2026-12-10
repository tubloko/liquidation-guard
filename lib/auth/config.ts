// Sign-in for Ask Krok (more questions per day after login): which providers are on, from the environment. Read by
// the layout (to show the sign-in options) and by lib/auth/auth.ts; it imports no auth library, so the page bundles
// stay as they are. Sign-in exists only while Ask is on, needs BETTER_AUTH_SECRET (≥ 32 characters) and at least one
// provider; each provider is on only when its own variables are set:
//   Google  GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET
//   E-mail  RESEND_API_KEY + AUTH_EMAIL_FROM (codes are kept 5 minutes in the Ask store); under `next dev` without a
//           Resend key the code is printed in the dev server's console instead (local only, lib/ask/config.ts rule).
import { askEnv, devStoreAllowed, type AskEnv } from "../ask/config";

export interface AuthEnv {
  secret: string;
  /** Fixed site URL (BETTER_AUTH_URL), else the request host when it is one of ours. */
  baseURL: string | null;
  google: { clientId: string; clientSecret: string } | null;
  email: { resendKey: string | null; from: string } | null;
  ask: AskEnv;
  /** Login e-mails per UTC day for the whole site (Resend's free plan sends 100 a day). */
  mailPerDay: number;
}

export function authEnv(env: Record<string, string | undefined>): AuthEnv | null {
  const ask = askEnv(env);
  if (!ask) return null;
  const secret = env.BETTER_AUTH_SECRET?.trim();
  if (!secret || secret.length < 32) return null;
  const gId = env.GOOGLE_CLIENT_ID?.trim(), gSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  const google = gId && gSecret ? { clientId: gId, clientSecret: gSecret } : null;
  const resendKey = env.RESEND_API_KEY?.trim() || null;
  const from = env.AUTH_EMAIL_FROM?.trim() || (devStoreAllowed(env) ? "Krok Labs <dev@localhost>" : "");
  const email = (resendKey && from) || (!resendKey && devStoreAllowed(env)) ? { resendKey, from } : null;
  if (!google && !email) return null;
  const n = Number(env.AUTH_MAIL_PER_DAY);
  return {
    secret,
    baseURL: env.BETTER_AUTH_URL?.trim().replace(/\/+$/, "") || null,
    google,
    email,
    ask,
    mailPerDay: Number.isFinite(n) && n > 0 && n <= 3000 ? n : 90,
  };
}

/** What the page needs to know (no secrets): which sign-in buttons to show. */
export const loginProviders = (env: Record<string, string | undefined>) => {
  const a = authEnv(env);
  return a ? { google: !!a.google, email: !!a.email } : null;
};

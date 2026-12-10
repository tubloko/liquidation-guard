// Ask Krok sign-in (lib/auth/*): Better Auth 1.7.30 with no database. The open question of the plan (e-mail code
// without a database) is tested here: the code is sent by one instance, checked by another and the session read by a
// third (three separate Better Auth instances = three serverless instances, sharing only the store and the secret).
// Sessions never reach the store; Google sign-in starts with no store command. Resend and Google are not called.
import { afterEach, describe, expect, it, vi } from "vitest";
import { authEnv, loginProviders } from "../lib/auth/config";
import { createAuth, handleAuth, verificationStorage, verifiedEmail } from "../lib/auth/auth";
import { countingStore, memoryStore } from "../lib/ask/store";

const SECRET = "test-secret-0123456789abcdef0123456789abcdef";
const BASE = {
  ASK_ENABLED: "on", ANTHROPIC_API_KEY: "k", UPSTASH_REDIS_REST_URL: "https://x.upstash.io", UPSTASH_REDIS_REST_TOKEN: "t",
  BETTER_AUTH_SECRET: SECRET, RESEND_API_KEY: "re_test_not_real", AUTH_EMAIL_FROM: "Krok Labs <login@mail.kroklabs.test>",
  GOOGLE_CLIENT_ID: "test-client.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET: "test-google-secret",
  NODE_ENV: "production", NEXT_PUBLIC_SITE_URL: "https://kroklabs.test",
};
const SITE = "https://kroklabs.test";

function mailbox() {
  const sent: { to: string[]; subject: string; text: string }[] = [];
  vi.stubGlobal("fetch", (async (url: string, init?: RequestInit) => {
    if (String(url) === "https://api.resend.com/emails") {
      sent.push(JSON.parse(String(init?.body)));
      return Response.json({ id: "email_test" });
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch);
  return sent;
}
afterEach(() => vi.unstubAllGlobals());

let ip = 0;
const post = (path: string, body: unknown, cookie = "", origin = SITE) =>
  new Request(`${SITE}/api/auth${path}`, { method: "POST", headers: { "content-type": "application/json", origin, "x-forwarded-for": `198.51.100.${++ip % 250}`, ...(cookie ? { cookie } : null) }, body: JSON.stringify(body) });
const cookiesOf = (r: Response) => r.headers.getSetCookie().map((c) => c.split(";")[0]).filter((c) => !c.endsWith("="));

describe("config: each provider only with its variables, sign-in only while Ask is on", () => {
  it("providers", () => {
    expect(loginProviders(BASE)).toEqual({ google: true, email: true });
    expect(loginProviders({ ...BASE, GOOGLE_CLIENT_SECRET: "" })).toEqual({ google: false, email: true });
    expect(loginProviders({ ...BASE, RESEND_API_KEY: "" })).toEqual({ google: true, email: false });
    expect(loginProviders({ ...BASE, RESEND_API_KEY: "", GOOGLE_CLIENT_ID: "" })).toBeNull();
    expect(loginProviders({ ...BASE, ASK_ENABLED: "" })).toBeNull();
    expect(loginProviders({ ...BASE, BETTER_AUTH_SECRET: "short" })).toBeNull();
    // under next dev without Resend: the code goes to the console (local only)
    expect(loginProviders({ ASK_ENABLED: "on", ANTHROPIC_API_KEY: "k", BETTER_AUTH_SECRET: SECRET, NODE_ENV: "development" })).toEqual({ google: false, email: true });
    expect(loginProviders({ ASK_ENABLED: "on", ANTHROPIC_API_KEY: "k", BETTER_AUTH_SECRET: SECRET, NODE_ENV: "production", ...{ UPSTASH_REDIS_REST_URL: "https://x.upstash.io", UPSTASH_REDIS_REST_TOKEN: "t" } })).toBeNull();
  });
});

describe("e-mail code sign-in without a database", () => {
  it("send on one instance, sign in on another, read the session on a third; only the code touches the store", async () => {
    const sent = mailbox();
    const mem = memoryStore();
    const store = countingStore(mem);
    const env = authEnv(BASE)!;
    const [a, b, c] = [createAuth(env, store, BASE), createAuth(env, store, BASE), createAuth(env, store, BASE)];

    const r1 = await a.handler(post("/email-otp/send-verification-otp", { email: "Someone@Example.com", type: "sign-in" }));
    expect(r1.status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toEqual(["someone@example.com"]);
    const code = /(\d{6})/.exec(sent[0].subject)![1];
    const afterSend = store.commands;

    const bad = await b.handler(post("/sign-in/email-otp", { email: "someone@example.com", otp: code === "000000" ? "111111" : "000000" }));
    expect(bad.status).toBe(400);
    const r2 = await b.handler(post("/sign-in/email-otp", { email: "someone@example.com", otp: code }));
    expect(r2.status).toBe(200);
    const cookies = cookiesOf(r2);
    expect(cookies.some((x) => x.startsWith("__Secure-krok.session_token="))).toBe(true);
    expect(cookies.some((x) => x.startsWith("__Secure-krok.session_data="))).toBe(true);
    const raw = r2.headers.getSetCookie().find((x) => x.startsWith("__Secure-krok.session_token="))!;
    expect(raw).toMatch(/HttpOnly/i);
    expect(raw).toMatch(/Secure/i);
    expect(raw).toMatch(/SameSite=Lax/i);
    expect(raw).toMatch(/Max-Age=2592000/);

    // a third instance reads it from the cookie alone; the store can even be emptied
    for (const k of mem.dump().keys()) await mem.pipeline([["DEL", k]]);
    const before = store.commands;
    const headers = new Headers({ cookie: cookies.join("; "), host: "kroklabs.test" });
    expect(await verifiedEmail(c, headers)).toBe("someone@example.com");
    expect(store.commands).toBe(before);

    // the code is single use
    const again = await c.handler(post("/sign-in/email-otp", { email: "someone@example.com", otp: code }));
    expect(again.status).toBe(400);

    // store: the code (and the day's mail counter), never a session, user or account
    expect(afterSend).toBeLessThanOrEqual(4);
    expect(store.log.filter((x) => x === "SET" || x === "GET" || x === "GETDEL" || x === "INCR" || x === "DEL").length).toBe(store.commands);
    const written = new Set(store.log);
    expect([...written].every((x) => ["SET", "GET", "GETDEL", "INCR", "DEL"].includes(x))).toBe(true);
  });

  it("the code store refuses every key but login codes", async () => {
    const mem = memoryStore();
    const s = verificationStorage(mem);
    await s.set("some-session-token", "{}", 100);
    await s.set("active-sessions-user1", "[]", 100);
    await s.set("verification:sign-in-otp-a@b.co", "x", 300);
    expect([...mem.dump().keys()]).toEqual(["auth:v1:verification:sign-in-otp-a@b.co"]);
    expect(await s.get("some-session-token")).toBeNull();
    expect(await s.getAndDelete("verification:sign-in-otp-a@b.co")).toBe("x");
    expect(mem.dump().size).toBe(0);
  });

  it("three wrong codes lock the code; the site-wide daily mail cap holds", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const sent = mailbox();
    const store = memoryStore();
    const env = { ...authEnv(BASE)!, mailPerDay: 1 };
    const a = createAuth(env, store, BASE);
    expect((await a.handler(post("/email-otp/send-verification-otp", { email: "a@example.com", type: "sign-in" }))).status).toBe(200);
    const code = /(\d{6})/.exec(sent[0].subject)![1];
    const wrong = code === "123456" ? "654321" : "123456";
    for (let i = 0; i < 3; i++) await a.handler(post("/sign-in/email-otp", { email: "a@example.com", otp: wrong }));
    expect((await a.handler(post("/sign-in/email-otp", { email: "a@example.com", otp: code }))).status).not.toBe(200);
    // past the cap the endpoint still answers as usual (no account oracle), but no e-mail goes out
    const capped = await a.handler(post("/email-otp/send-verification-otp", { email: "b@example.com", type: "sign-in" }));
    expect(capped.status).toBe(200);
    expect(sent).toHaveLength(1);
  });

  it("refuses a POST from another site; 404 while sign-in is off", async () => {
    const a = createAuth(authEnv(BASE)!, memoryStore(), BASE);
    const sent = mailbox();
    const r = await handleAuth(post("/email-otp/send-verification-otp", { email: "a@example.com", type: "sign-in" }, "", "https://evil.example"), a, BASE);
    expect(r.status).toBe(403);
    expect(sent).toHaveLength(0);
    expect((await handleAuth(post("/email-otp/send-verification-otp", { email: "a@example.com", type: "sign-in" }), a, BASE)).status).toBe(200);
    expect((await handleAuth(post("/sign-in/social", { provider: "google" }), null, BASE)).status).toBe(404);
  });
});

describe("Google sign-in starts with no store command", () => {
  it("redirects to Google with openid + email only, our callback, PKCE and the state in a cookie", async () => {
    const store = countingStore(memoryStore());
    const a = createAuth(authEnv(BASE)!, store, BASE);
    const r = await a.handler(post("/sign-in/social", { provider: "google", callbackURL: "/w/test" }));
    expect(r.status).toBe(200);
    const j = (await r.json()) as { url: string; redirect: boolean };
    const u = new URL(j.url);
    expect(u.origin + u.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(u.searchParams.get("scope")).toBe("openid email");
    expect(u.searchParams.get("redirect_uri")).toBe(`${SITE}/api/auth/callback/google`);
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    expect(r.headers.getSetCookie().some((c) => c.startsWith("__Secure-krok.state=") || c.includes("oauth_state"))).toBe(true);
    expect(store.commands).toBe(0);
  });
  it("on a preview host without BETTER_AUTH_URL, the callback is that host", async () => {
    const env = { ...BASE, NEXT_PUBLIC_SITE_URL: "https://kroklabs.test", VERCEL_BRANCH_URL: "solana-liquidation-guard-git-feat-ask-team.vercel.app" };
    const a = createAuth(authEnv(env)!, memoryStore(), env);
    const host = "https://solana-liquidation-guard-git-feat-ask-team.vercel.app";
    const r = await a.handler(new Request(`${host}/api/auth/sign-in/social`, { method: "POST", headers: { "content-type": "application/json", origin: host, host: host.slice(8) }, body: JSON.stringify({ provider: "google", callbackURL: "/" }) }));
    expect(r.status).toBe(200);
    expect(new URL(((await r.json()) as { url: string }).url).searchParams.get("redirect_uri")).toBe(`${host}/api/auth/callback/google`);
  });
});

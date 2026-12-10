"use client";
// Sign-in for more Ask questions (5 a day instead of 1): Google, or a 6-digit code by e-mail. Calls /api/auth
// (Better Auth, lib/auth/auth.ts) with plain fetch, no auth client library. Only the providers the server has set up
// are shown. Google leaves the page and comes back to it signed in.
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/primitives";
import { Spinner } from "@/components/ui/icons";

export interface LoginProviders { google: boolean; email: boolean }

const call = async (path: string, body: unknown) => {
  const r = await fetch(`/api/auth${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = (await r.json().catch(() => ({}))) as { url?: string; user?: { email?: string } };
  return { ok: r.ok, status: r.status, j };
};

export default function AskLogin({ providers, onSignedIn }: { providers: LoginProviders; onSignedIn: (email: string) => void }) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"email" | "code">("email");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const google = async () => {
    setBusy(true);
    setErr(null);
    const r = await call("/sign-in/social", { provider: "google", callbackURL: window.location.pathname + window.location.search }).catch(() => null);
    if (r?.ok && r.j.url) return window.location.assign(r.j.url);
    setBusy(false);
    setErr("Could not start Google sign-in. Try again.");
  };
  const send = async () => {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return setErr("Enter an e-mail address.");
    setBusy(true);
    setErr(null);
    const r = await call("/email-otp/send-verification-otp", { email: email.trim(), type: "sign-in" }).catch(() => null);
    setBusy(false);
    if (r?.ok) setStep("code");
    else setErr(r?.status === 429 ? "Too many codes. Try again in a minute." : "Could not send the code. Try again.");
  };
  const verify = async () => {
    setBusy(true);
    setErr(null);
    const r = await call("/sign-in/email-otp", { email: email.trim(), otp: code.trim() }).catch(() => null);
    setBusy(false);
    if (r?.ok) onSignedIn(r.j.user?.email ?? email.trim().toLowerCase());
    else setErr(r?.status === 403 ? "Too many tries. Ask for a new code." : "That code did not work. Check it or ask for a new one.");
  };

  return (
    <div className="flex flex-col gap-3" data-ask="login">
      <p className="text-[13px] font-medium">Sign in for 5 questions a day</p>
      {providers.google && (
        <Button type="button" onClick={() => void google()} disabled={busy} className="self-start">
          Continue with Google
        </Button>
      )}
      {providers.email && (
        <form
          className="flex flex-wrap items-center gap-2"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void (step === "email" ? send() : verify());
          }}
        >
          {step === "email" ? (
            <>
              <label htmlFor="ask-login-email" className="sr-only">
                E-mail
              </label>
              <Field id="ask-login-email" type="email" autoComplete="email" placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} className="min-w-0 flex-1 text-[13px]" />
              <Button type="submit" size="sm" disabled={busy}>
                {busy ? <Spinner size={13} /> : null} Send code
              </Button>
            </>
          ) : (
            <>
              <label htmlFor="ask-login-code" className="sr-only">
                Code from the e-mail
              </label>
              <Field id="ask-login-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="6-digit code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} className="w-32 text-[13px]" />
              <Button type="submit" size="sm" variant="primary" disabled={busy || code.length !== 6}>
                {busy ? <Spinner size={13} /> : null} Sign in
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => (setStep("email"), setCode(""))}>
                New code
              </Button>
            </>
          )}
        </form>
      )}
      {err && (
        <p role="alert" className="text-[13px] text-danger">
          {err}
        </p>
      )}
      <p className="text-[13px] text-muted">We keep a session cookie for 30 days. No password, no profile.</p>
    </div>
  );
}

"use client";
// "Pro alerts (coming soon)": the demand test. Collects a Telegram username or an e-mail with explicit consent;
// POST /api/waitlist stores it (Upstash) when configured. Without that config the block says sign-ups are not open
// and shows no form. No billing.
import { useState } from "react";
import { Bell, Check, Spinner } from "@/components/ui/icons";
import { CONSENT_TEXT, CONTACT_ERROR, HONEYPOT_FIELD, parseContact } from "@/lib/waitlist/contact";

type State = { kind: "idle" } | { kind: "busy" } | { kind: "done"; message: string } | { kind: "error"; message: string };

export default function ProAlertsWaitlist({ enabled, page, bare = false }: { enabled: boolean; page: string; /** Inside a board card: no card chrome and no title of its own. */ bare?: boolean }) {
  const [contact, setContact] = useState("");
  const [consent, setConsent] = useState(false);
  const [trap, setTrap] = useState(""); // honeypot
  const [state, setState] = useState<State>({ kind: "idle" });

  const send = async (action: "join" | "delete") => {
    if (!parseContact(contact)) return setState({ kind: "error", message: CONTACT_ERROR });
    if (action === "join" && !consent) return setState({ kind: "error", message: "Please tick the consent box first." });
    setState({ kind: "busy" });
    try {
      const r = await fetch("/api/waitlist", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, contact, consent: action === "join" ? consent : undefined, [HONEYPOT_FIELD]: trap, page }),
      });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; message?: string; error?: string };
      if (r.ok && j.ok) setState({ kind: "done", message: j.message ?? "Done." });
      else setState({ kind: "error", message: j.error ?? `Request failed (HTTP ${r.status}).` });
    } catch {
      setState({ kind: "error", message: "Network error. Try again." });
    }
  };

  return (
    <section className={bare ? "relative" : "card relative p-4 sm:p-5"} aria-labelledby={bare ? undefined : "pro-alerts-title"} aria-label={bare ? "Pro alerts waitlist" : undefined}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl">
          {!bare && (
            <h2 id="pro-alerts-title" className="flex items-center gap-2 text-sm font-semibold">
              <Bell size={16} /> Pro alerts <span className="badge">coming soon</span>
            </h2>
          )}
          <p className={bare ? "text-[13px] text-muted" : "mt-1.5 text-sm text-muted"}>
            A Telegram or e-mail message when SOL comes within your chosen distance of a large liquidation cluster (perps and lending), and
            when a big one fires. Leave a contact to hear once when it opens. Free map stays free; no payment is asked here.
          </p>
        </div>
      </div>

      {!enabled ? (
        <p className="mt-3 text-sm text-faint">Sign-ups are not open on this deployment yet.</p>
      ) : state.kind === "done" ? (
        <p className="mt-3 flex items-center gap-2 text-sm" role="status">
          <Check size={16} className="text-safe" /> {state.message}
        </p>
      ) : (
        <form
          className="mt-3 flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void send("join");
          }}
          noValidate
        >
          <div className="flex flex-col gap-2 sm:flex-row">
            <label className="sr-only" htmlFor="wl-contact">
              Telegram username or e-mail
            </label>
            <input
              id="wl-contact"
              className="field min-w-0 flex-1 text-sm"
              placeholder="@telegram_username or you@example.com"
              autoComplete="email"
              maxLength={254}
              value={contact}
              onChange={(e) => setContact(e.target.value)}
              aria-invalid={state.kind === "error" && state.message === CONTACT_ERROR}
            />
            <button type="submit" className="btn btn-primary" disabled={state.kind === "busy"}>
              {state.kind === "busy" ? <Spinner size={14} /> : null} Join the waitlist
            </button>
          </div>
          {/* Honeypot: hidden from people and assistive tech, with a name and label no autofill recognises; bots that fill
              it get a normal answer and nothing is stored. */}
          <div aria-hidden className="absolute -left-[9999px] h-px w-px overflow-hidden">
            <label htmlFor="wl-hp">Leave this empty</label>
            <input id="wl-hp" name={HONEYPOT_FIELD} type="text" tabIndex={-1} autoComplete="off" data-1p-ignore data-lpignore="true" value={trap} onChange={(e) => setTrap(e.target.value)} />
          </div>
          <label className="flex items-start gap-2 text-xs text-muted">
            <input type="checkbox" className="mt-0.5" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
            <span>{CONSENT_TEXT}</span>
          </label>
          {state.kind === "error" && (
            <p className="text-xs text-danger" role="alert">
              {state.message}
            </p>
          )}
        </form>
      )}

      <details className="mt-3 text-xs text-muted">
        <summary className="cursor-pointer text-faint">Privacy: what is stored, why, and how to delete it</summary>
        <ul className="mt-2 flex max-w-3xl list-disc flex-col gap-1 pl-5">
          <li>
            Stored: the Telegram username or e-mail you enter, the time you agreed, the version of the consent text and the page you signed up on.
            Nothing else: no IP address, no cookies, no tracking.
          </li>
          <li>Why: only to tell you once when Pro alerts open. Not shared, not sold, not used for anything else.</li>
          <li>Where: an Upstash Redis database used only by this site. Each entry expires automatically 12 months after you sign up.</li>
          <li>
            Abuse protection: a salted hash of your IP address (for IPv6, of its /64 network) is counted for one hour (at most 5 requests), then
            it expires. The IP itself is never stored.
          </li>
          <li>
            Delete: type the same username or e-mail above and press{" "}
            {enabled ? (
              <button type="button" className="underline underline-offset-2" onClick={() => void send("delete")} disabled={state.kind === "busy"}>
                Delete my entry
              </button>
            ) : (
              "Delete my entry"
            )}
            . The answer is the same whether or not it was on the list.
          </li>
        </ul>
      </details>
    </section>
  );
}

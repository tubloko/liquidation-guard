"use client";
// The Feedback dialog (loaded on first open; components/feedback/Feedback.tsx). Sends POST /api/feedback
// (lib/feedback/): the message, quick tags, an optional contact, the page (wallet address only when the box is ticked)
// and theme · screen size · browser family. On failure the text stays in the form, with Copy and a link to write
// to the bot instead (NEXT_PUBLIC_TELEGRAM_BOT; without it, an e-mail to CONTACT_EMAIL).
import { useEffect, useRef, useState } from "react";
import { Dialog } from "@/components/ui/Sheet";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Field, TextArea, ToggleChip } from "@/components/ui/primitives";
import { Check, CheckCircle, Copy, External, Spinner } from "@/components/ui/icons";
import { TLink } from "@/components/ui/RouteTransition";
import { useModal } from "@/components/ui/hooks";
import { parseContact } from "@/lib/waitlist/contact";
import { CONTACT_EMAIL } from "@/lib/brand/name";
import { resolveTheme } from "@/lib/ui/theme";
import {
  browserFamily, FEEDBACK_HONEYPOT, isWalletPage, MAX_CONTACT, MAX_MESSAGE, MIN_MESSAGE, redactPath, TAGS, viewportBucket,
  type FeedbackCode, type FeedbackPayload, type TagId,
} from "@/lib/feedback/shared";

const BOT = process.env.NEXT_PUBLIC_TELEGRAM_BOT?.replace(/^@/, "");
const FALLBACK = BOT
  ? { href: `https://t.me/${BOT}?start=feedback`, label: "Write in Telegram", external: true }
  : { href: `mailto:${CONTACT_EMAIL}`, label: "Email us", external: false };

type State = { kind: "idle" } | { kind: "busy" } | { kind: "done" } | { kind: "error"; code: FeedbackCode | "network"; message: string; field?: "message" | "contact" };

export default function FeedbackDialog({ onClose }: { onClose: () => void }) {
  useModal(onClose);
  const [path] = useState(() => window.location.pathname);
  const [message, setMessage] = useState("");
  const [tags, setTags] = useState<TagId[]>([]);
  const [contact, setContact] = useState("");
  const [attach, setAttach] = useState(false);
  const [trap, setTrap] = useState(""); // honeypot
  const [state, setState] = useState<State>({ kind: "idle" });
  const [copied, setCopied] = useState(false);
  const text = useRef<HTMLTextAreaElement>(null);
  const done = useRef<HTMLButtonElement>(null);
  const walletPage = isWalletPage(path);

  useEffect(() => text.current?.focus(), []);
  useEffect(() => {
    if (state.kind === "done") done.current?.focus();
  }, [state.kind]);

  const toggle = (id: TagId) => setTags((t) => (t.includes(id) ? t.filter((x) => x !== id) : [...t, id]));

  const submit = async () => {
    const m = message.trim();
    if (m.length < MIN_MESSAGE) return setState({ kind: "error", code: "invalid", field: "message", message: `Write at least ${MIN_MESSAGE} characters.` });
    if (contact.trim() && !parseContact(contact)) return setState({ kind: "error", code: "invalid", field: "contact", message: "Enter a Telegram @username or an e-mail, or leave it empty." });
    const payload: FeedbackPayload = {
      message: m,
      tags,
      contact: contact.trim() || undefined,
      page: walletPage && attach ? path : redactPath(path),
      attachWallet: walletPage && attach,
      theme: resolveTheme(document.documentElement.dataset.theme),
      viewport: viewportBucket(window.innerWidth),
      browser: browserFamily(navigator.userAgent),
      [FEEDBACK_HONEYPOT]: trap,
    };
    setState({ kind: "busy" });
    try {
      const r = await fetch("/api/feedback", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; code?: FeedbackCode; error?: string };
      if (r.ok && j.ok) return setState({ kind: "done" });
      const code = j.code ?? "failed";
      setState({
        kind: "error",
        code,
        message: code === "unconfigured" ? "Sending is not set up here yet. Your text is kept." : (j.error ?? `Could not send (HTTP ${r.status}).`),
      });
    } catch {
      setState({ kind: "error", code: "network", message: "Could not send. Check the connection and try again." });
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message);
      setCopied(true);
    } catch {
      text.current?.select();
    }
  };

  const busy = state.kind === "busy";
  const err = state.kind === "error" ? state : null;
  const sinkDown = err && err.code !== "invalid";

  return (
    <Dialog
      labelledBy="feedback-title"
      onClose={onClose}
      data-testid="feedback-dialog"
      heading={
        <h2 id="feedback-title" className="text-[20px] font-semibold tracking-tight">
          Feedback
        </h2>
      }
    >
      {state.kind === "done" ? (
        <div className="mt-4 flex flex-col items-start gap-4" role="status">
          <p className="flex items-center gap-2 text-[15px] font-medium">
            <CheckCircle size={20} className="text-safe" /> Thanks — sent.
          </p>
          <Button ref={done} variant="primary" onClick={onClose}>
            Close
          </Button>
        </div>
      ) : (
        <form
          className="mt-4 flex flex-col gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className="flex flex-col gap-1.5">
            <div className="flex items-baseline justify-between gap-3">
              <label htmlFor="fb-message" className="text-[13px] font-medium">
                What&apos;s missing or confusing?
              </label>
              <span className="num text-[11px] text-muted" aria-hidden>
                {message.length} / {MAX_MESSAGE}
              </span>
            </div>
            <TextArea
              ref={text}
              id="fb-message"
              rows={5}
              required
              minLength={MIN_MESSAGE}
              maxLength={MAX_MESSAGE}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              invalid={err?.field === "message"}
              aria-describedby={err?.field === "message" ? "fb-error" : undefined}
              className="text-[13px]"
            />
          </div>

          <div className="flex flex-wrap gap-2" role="group" aria-label="Type (optional)">
            {TAGS.map((t) => (
              <ToggleChip key={t.id} pressed={tags.includes(t.id)} onClick={() => toggle(t.id)}>
                {tags.includes(t.id) && <Check size={14} />} {t.label}
              </ToggleChip>
            ))}
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="fb-contact" className="text-[13px] font-medium">
              Telegram @ or e-mail <span className="font-normal text-muted">(optional)</span>
            </label>
            <Field
              id="fb-contact"
              className="text-[13px]"
              placeholder="@username or e-mail"
              autoComplete="email"
              maxLength={MAX_CONTACT}
              value={contact}
              onChange={(e) => setContact(e.target.value)}
              invalid={err?.field === "contact"}
              aria-describedby={err?.field === "contact" ? "fb-error" : undefined}
            />
          </div>

          {walletPage && (
            <label className="flex items-start gap-2 text-[13px]">
              <input type="checkbox" className="mt-0.5" checked={attach} onChange={(e) => setAttach(e.target.checked)} />
              <span>
                Attach the wallet on this page <span className="text-muted">(off: the address is not sent)</span>
              </span>
            </label>
          )}

          {/* Honeypot: hidden from people and assistive tech; bots that fill it get a normal answer, nothing is sent. */}
          <div aria-hidden className="absolute -left-[9999px] h-px w-px overflow-hidden">
            <label htmlFor="fb-hp">Leave this empty</label>
            <input id="fb-hp" name={FEEDBACK_HONEYPOT} type="text" tabIndex={-1} autoComplete="off" data-1p-ignore data-lpignore="true" value={trap} onChange={(e) => setTrap(e.target.value)} />
          </div>

          {err && (
            <div className="flex flex-col gap-3" data-testid="feedback-error">
              <p id="fb-error" className="text-[13px] text-danger" role="alert">
                {err.message}
              </p>
              {sinkDown && (
                <div className="flex flex-wrap gap-2">
                  <ButtonLink href={FALLBACK.href} target={FALLBACK.external ? "_blank" : undefined} rel={FALLBACK.external ? "noreferrer" : undefined} variant="secondary" size="sm" data-testid="feedback-fallback">
                    <External size={14} /> {FALLBACK.label}
                  </ButtonLink>
                  <Button type="button" variant="ghost" size="sm" onClick={() => void copy()} disabled={!message}>
                    {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? "Copied" : "Copy text"}
                  </Button>
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-[13px] text-muted">
              Also sent: theme, screen size, browser. <TLink href="/privacy#feedback" className="underline underline-offset-2" onClick={onClose}>Privacy</TLink>
            </p>
            <Button type="submit" variant="primary" disabled={busy} className="ml-auto">
              {busy ? <Spinner size={14} /> : null} Send
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

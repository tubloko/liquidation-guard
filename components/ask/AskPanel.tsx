"use client";
// The Ask Krok panel, self-contained: it takes the page context as props (the wallet on screen and its Kamino
// positions, the page) and knows nothing about where it is mounted (AskShell: drawer or sheet). One question per
// answer; the wallet goes with a question only when "Use this wallet" is ticked for it (off by default, every time).
// A question opened from a card arrives prefilled and is not sent until the user presses Ask.
import { useEffect, useMemo, useRef, useState } from "react";
import { TLink } from "@/components/ui/RouteTransition";
import { askStream } from "@/lib/ask/client";
import type { AskContext, AskPosition } from "@/lib/ask/bus";
import { isReducedMotion } from "@/lib/ui/motion";
import { PROGRESS, type AskAction, type AskErrorCode, type AskSource, type NumberMark } from "@/lib/ask/shared";
import AskField from "./AskField";
import AskAnswer from "./AskAnswer";
import AskSources from "./AskSources";
import AskProgress from "./AskProgress";
import AskActions from "./AskActions";
import AskWebSources from "./AskWebSources";
import AskLogin, { type LoginProviders } from "./AskLogin";
import { Button } from "@/components/ui/Button";

type Phase =
  | { k: "idle" }
  | { k: "asking"; progress: string; text: string; sources: AskSource[] }
  | { k: "done"; text: string; marks: NumberMark[]; sources: AskSource[]; left: number | null; actions: AskAction[] }
  | { k: "error"; code: AskErrorCode; message: string; left?: number | null };

/** Suggested questions for an empty panel, from the page context. */
export function chipsFor(ctx: AskContext, first: AskPosition | undefined): string[] {
  // One about a position, one about a protocol, one about the market (owner 2026-12-10: Ask is wider than liquidations).
  if (ctx.wallet && first) return [`How far is my ${first.pair || "Kamino"} loan from liquidation?`, "How does Kamino liquidate a loan?", "Why do funding rates turn negative?"];
  if (ctx.wallet) return ["Which of my positions is closest to liquidation?", "How does Jupiter Perps liquidate a position?", "Why do funding rates turn negative?"];
  if (ctx.page === "map") return ["What is a liquidation wall?", "How does Hyperliquid liquidate a position?", "How does a liquidation cascade start?"];
  return ["How do I lower my liquidation price?", "How does Jupiter Perps set funding?", "What makes a stablecoin lose its peg?"];
}

/** The positions in the order the request labels them (K1, K2 …): the one the question is about first. */
export function orderPositions(list: AskPosition[], focus?: string): AskPosition[] {
  const i = focus ? list.findIndex((p) => p.rowId === focus) : -1;
  return i > 0 ? [list[i], ...list.slice(0, i), ...list.slice(i + 1)] : list;
}

/** Briefly highlights the board row of a position the answer read (no motion beyond a colour fade; none if reduced). */
function highlightRow(rowId: string) {
  const el = document.querySelector<HTMLElement>(`[data-position="${CSS.escape(rowId)}"]`);
  if (!el) return;
  const r = el.getBoundingClientRect();
  if (r.bottom < 0 || r.top > window.innerHeight) el.scrollIntoView({ behavior: isReducedMotion() ? "auto" : "smooth", block: "center" });
  el.setAttribute("data-ask-hit", "");
  setTimeout(() => el.removeAttribute("data-ask-hit"), isReducedMotion() ? 1200 : 1800);
}

export default function AskPanel({ context, initialQuestion, focusRowId, autoSend = false, login = null, onClose }: {
  context: AskContext;
  initialQuestion?: string;
  focusRowId?: string;
  /** The question was typed elsewhere (the home page line): send it once on mount, as if Ask was pressed here. */
  autoSend?: boolean;
  /** The sign-in providers this deployment has (null: no sign-in). */
  login?: LoginProviders | null;
  onClose?: () => void;
}) {
  // Signed in? (GET /api/auth/get-session reads the encrypted cookie; undefined until known.)
  const [me, setMe] = useState<string | null | undefined>(login ? undefined : null);
  const [showLogin, setShowLogin] = useState(false);
  useEffect(() => {
    if (!login) return;
    let live = true;
    fetch("/api/auth/get-session")
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { user?: { email?: string } } | null) => live && setMe(j?.user?.email ?? null))
      .catch(() => live && setMe(null));
    return () => {
      live = false;
    };
  }, [login]);
  const signOut = async () => {
    await fetch("/api/auth/sign-out", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => null);
    setMe(null);
  };
  const [question, setQuestion] = useState(initialQuestion ?? "");
  const [consent, setConsent] = useState(false);
  const [phase, setPhase] = useState<Phase>({ k: "idle" });
  const field = useRef<HTMLTextAreaElement>(null);
  const abort = useRef<AbortController | null>(null);
  const positions = useMemo(() => orderPositions(context.kamino, focusRowId), [context.kamino, focusRowId]);

  useEffect(() => {
    const el = field.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
    return () => abort.current?.abort();
  }, []);

  const send = async () => {
    abort.current?.abort();
    const ac = new AbortController();
    abort.current = ac;
    const shared = consent && !!context.wallet;
    const sent = shared ? positions : [];
    setPhase({ k: "asking", progress: PROGRESS.start, text: "", sources: [] });
    await askStream(
      {
        question: question.trim(),
        page: context.page,
        ...(shared ? { wallet: context.wallet!, kamino: sent.map((p) => ({ account: p.account, pair: p.pair })), ...(focusRowId?.includes("|") ? { focus: focusRowId.slice(focusRowId.indexOf("|") + 1) } : null) } : null),
      },
      (e) => {
        if (e.t === "progress") setPhase((p) => (p.k === "asking" ? { ...p, progress: e.text } : p));
        else if (e.t === "text") setPhase((p) => (p.k === "asking" ? { ...p, text: p.text + e.d } : p));
        else if (e.t === "source") setPhase((p) => (p.k === "asking" ? { ...p, sources: [...p.sources, e.source] } : p));
        else if (e.t === "done") {
          setPhase({ k: "done", text: e.text, marks: e.marks, sources: e.sources, left: e.left, actions: e.actions ?? [] });
          // the positions the answer read → their rows on the board
          if (shared) for (const id of (e.positions ?? []).slice(0, 3)) highlightRow(`${context.wallet}|${id}`);
        } else if (e.t === "action") {
          // shown with the answer (done.actions)
        } else setPhase({ k: "error", code: e.code, message: e.message, left: e.left });
      },
      ac.signal,
    );
    setConsent(false); // consent is per question: the next one starts unticked again
  };

  // A question typed on the home page: sent once, through send() above (no second request path). The timer makes it
  // one send under React's development double-mount, and it runs after the mount effect that focuses the field.
  useEffect(() => {
    if (!autoSend || !(initialQuestion ?? "").trim()) return;
    const id = setTimeout(() => void send(), 0);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per mount: the panel is re-keyed per request
  }, []);

  const busy = phase.k === "asking";
  const chips = phase.k === "idle" && !question ? chipsFor(context, positions[0]) : [];
  const left = phase.k === "done" || phase.k === "error" ? phase.left : undefined;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pt-3 pb-5 sm:px-5" data-ask="panel">
      {phase.k === "asking" && (
        <>
          {!phase.text && <AskProgress text={phase.progress} />}
          {phase.text && <AskAnswer text={phase.text} marks={null} sources={phase.sources} streaming />}
        </>
      )}
      {phase.k === "done" && (
        <>
          <AskAnswer text={phase.text} marks={phase.marks} sources={phase.sources} streaming={false} />
          <AskSources sources={phase.sources} marks={phase.marks} />
          <AskWebSources sources={phase.sources} marks={phase.marks} />
          <AskActions actions={phase.actions} wallet={context.wallet} onWalletPage={context.page === "w"} />
        </>
      )}
      {phase.k === "error" && (
        <p role="alert" className="text-[13px] text-danger" data-ask="error" data-code={phase.code}>
          {phase.message}
        </p>
      )}
      <AskField
        ref={field}
        value={question}
        onChange={setQuestion}
        onSubmit={() => void send()}
        busy={busy}
        chips={chips}
        wallet={!!context.wallet}
        consent={consent}
        onConsent={setConsent}
        positions={positions.length}
      />
      {login && me === null && (showLogin || (phase.k === "error" && phase.code === "quota")) && (
        <AskLogin
          providers={login}
          onSignedIn={(email) => {
            setMe(email);
            setShowLogin(false);
            if (phase.k === "error") setPhase({ k: "idle" });
          }}
        />
      )}
      {login && me && (
        <p className="flex flex-wrap items-center gap-x-2 text-[13px] text-muted" data-ask="account">
          Signed in as {me}
          <Button variant="ghost" size="xs" onClick={() => void signOut()}>
            Sign out
          </Button>
        </p>
      )}
      {login && me === null && !showLogin && !(phase.k === "error" && phase.code === "quota") && (
        <Button variant="ghost" size="sm" className="self-start" onClick={() => setShowLogin(true)} data-ask="login-open">
          Sign in for 5 questions a day
        </Button>
      )}
      <p className="text-[13px] text-muted" data-ask="footer">
        {left !== undefined && left !== null ? <span className="num">{left === 1 ? "1 question left today. " : `${left} questions left today. `}</span> : null}
        Explanations and maths, not advice. Ask Krok never signs or sends.{" "}
        <TLink href="/privacy#ask" className="underline underline-offset-2" onClick={onClose}>
          Privacy
        </TLink>
      </p>
    </div>
  );
}

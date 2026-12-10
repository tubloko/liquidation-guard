"use client";
// Where the Ask panel lives (loaded on first open): a right-side Drawer from 768 px (the page stays visible and
// clickable), the bottom Sheet on phones. Both close on Escape and a press outside, keep Tab inside and give focus back
// to the opener (components/ui/Sheet.tsx). The panel itself (AskPanel) only takes the page context as props.
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Drawer, Sheet } from "@/components/ui/Sheet";
import { useAskContext, type AskOpen } from "@/lib/ask/bus";
import { ASK_NAME } from "@/lib/ask/shared";
import AskPanel from "./AskPanel";
import AskDust from "./AskDust";
import type { AskOpenNow } from "./copy";
import { Sparkle } from "@/components/ui/icons";
import type { LoginProviders } from "./AskLogin";

const WIDE = "(min-width: 768px)";

export default function AskShell({ request, login, onClose }: { request: AskOpen & { n: number }; login: LoginProviders | null; onClose: () => void }) {
  const ctx = useAskContext();
  const [wide, setWide] = useState(() => typeof window !== "undefined" && !!window.matchMedia?.(WIDE).matches);
  useEffect(() => {
    const mq = window.matchMedia?.(WIDE);
    if (!mq) return;
    const set = () => setWide(mq.matches);
    mq.addEventListener?.("change", set);
    return () => mq.removeEventListener?.("change", set);
  }, []);
  // The bottom sheet is modal: the page under it does not scroll. The drawer leaves the page alone.
  useEffect(() => {
    if (wide) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [wide, onClose]);

  const heading = (
    <h2 id="ask-title" className="flex items-center gap-2 text-[20px] font-semibold tracking-tight" data-ask="title">
      <Sparkle size={18} />
      <span data-ask="title-text">{ASK_NAME}</span>
      <AskDust n={3} />
    </h2>
  );
  const body = <AskPanel key={request.n} context={ctx} initialQuestion={request.question} focusRowId={request.rowId} autoSend={(request as Partial<AskOpenNow>).send === true} login={login} onClose={onClose} />;
  const shell = wide ? (
    <Drawer labelledBy="ask-title" heading={heading} onClose={onClose} data-testid="ask-drawer">
      {body}
    </Drawer>
  ) : (
    <Sheet labelledBy="ask-title" heading={heading} onClose={onClose} data-testid="ask-sheet">
      {body}
    </Sheet>
  );
  return typeof document !== "undefined" ? createPortal(<div data-ask="root">{shell}</div>, document.body) : null;
}

"use client";
// Ask Krok's entry in the header (every page). Rendered by app/layout.tsx only when Ask is on (lib/ask/config.ts, read
// on the server), so with the flag off nothing of Ask appears. It also listens for "open with this question" from the
// card entry points (AskChip) and tells them Ask is on. The panel (drawer / sheet, form, stream reader) is its own
// chunk, loaded on first hover, focus or open. The entry is the gradient pill of the AI look (ask.css); until the panel
// was opened once in this browser it also carries a "New" cue (localStorage, best effort).
import dynamic from "next/dynamic";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Sparkle } from "@/components/ui/icons";
import { ASK_OPEN_EVENT, openAsk, setAskAvailable, type AskOpen } from "@/lib/ask/bus";
import type { LoginProviders } from "./AskLogin";
import AskDust from "./AskDust";
import { ASK_SEEN_KEY } from "./copy";
import "./ask.css";

const AskShell = dynamic(() => import("./AskShell"), { ssr: false });
const preload = () => void import("./AskShell");

export default function AskEntry({ login = null }: { /** Sign-in providers on this deployment (lib/auth/config.ts), or null. */ login?: LoginProviders | null }) {
  const [open, setOpen] = useState<(AskOpen & { n: number }) | null>(null);
  useEffect(() => {
    setAskAvailable(true);
    const on = (e: Event) => setOpen((o) => ({ ...(e as CustomEvent<AskOpen>).detail, n: (o?.n ?? 0) + 1 }));
    window.addEventListener(ASK_OPEN_EVENT, on);
    return () => {
      window.removeEventListener(ASK_OPEN_EVENT, on);
      setAskAvailable(false);
    };
  }, []);
  const close = useCallback(() => setOpen(null), []);
  // First visit: show the cue after mount (the server cannot know); opening Ask once clears it for good.
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    try {
      setFresh(localStorage.getItem(ASK_SEEN_KEY) === null);
    } catch {}
  }, []);
  useEffect(() => {
    if (!open) return;
    setFresh(false);
    try {
      localStorage.setItem(ASK_SEEN_KEY, "1");
    } catch {}
  }, [open]);
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        data-ask="entry"
        data-new={fresh || undefined}
        data-drawer-keep
        onClick={() => (open ? close() : openAsk())}
        onPointerEnter={preload}
        onFocus={preload}
        aria-haspopup="dialog"
        aria-expanded={!!open}
        aria-label={fresh ? "Ask Krok, new" : "Ask Krok"}
        title="Ask Krok"
      >
        <Sparkle size={16} />
        <span className="hidden sm:inline">Ask</span>
        <span className="-ml-1 hidden lg:inline">Krok</span>
        {fresh && (
          <span data-ask="new" className="hidden md:inline" aria-hidden>
            New
          </span>
        )}
        <AskDust />
      </Button>
      {open && <AskShell request={open} login={login} onClose={close} />}
    </>
  );
}

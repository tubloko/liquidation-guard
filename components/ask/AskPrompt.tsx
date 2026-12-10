"use client";
// The Ask line on the home page: a real field. Type a question, press Enter or "Ask Krok": the Ask panel opens with
// that question in its own field and sends it through the panel's send path (AskPanel `autoSend`); this component
// makes no request of its own. An empty line does nothing (the cursor goes to the field). The limit and the counter are the panel's
// (QUESTION_MAX). No wallet goes with it: the home page has none, and the panel's consent box starts unticked.
// Renders nothing while Ask is off.
import { useRef, useState } from "react";
import { Sparkle } from "@/components/ui/icons";
import { useAskAvailable } from "@/lib/ask/bus";
import { QUESTION_MAX } from "@/lib/ask/shared";
import AskDust from "./AskDust";
import { ASK_PLACEHOLDER, askNow } from "./copy";

export default function AskPrompt({ className = "" }: { className?: string }) {
  const on = useAskAvailable();
  const [value, setValue] = useState("");
  const input = useRef<HTMLInputElement>(null);
  if (!on) return null;
  const q = value.trim();
  return (
    <form
      data-ask="prompt"
      data-drawer-keep
      className={className}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!q) return void input.current?.focus();
        askNow(q);
        setValue("");
      }}
    >
      <Sparkle size={16} />
      <label htmlFor="ask-home" className="sr-only">
        Ask Krok
      </label>
      <input ref={input} id="ask-home" data-ask="prompt-input" type="text" enterKeyHint="send" autoComplete="off" maxLength={QUESTION_MAX} value={value} placeholder={ASK_PLACEHOLDER} onChange={(e) => setValue(e.target.value)} />
      {value && (
        <span className="num text-[11px] text-muted" aria-hidden>
          {value.length} / {QUESTION_MAX}
        </span>
      )}
      <button type="submit" data-ask="prompt-go" aria-haspopup="dialog">
        Ask Krok
      </button>
      <AskDust n={3} />
    </form>
  );
}

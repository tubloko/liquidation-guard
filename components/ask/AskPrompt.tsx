"use client";
// The Ask line on the home page: looks like a field, opens the Ask panel (nothing is sent). One visible entry outside
// the header, so a first-time visitor meets Ask where they start. Renders nothing while Ask is off.
import { Sparkle } from "@/components/ui/icons";
import { openAsk, useAskAvailable } from "@/lib/ask/bus";
import AskDust from "./AskDust";
import { ASK_PLACEHOLDER } from "./copy";

export default function AskPrompt({ className = "" }: { className?: string }) {
  const on = useAskAvailable();
  if (!on) return null;
  return (
    <button type="button" data-ask="prompt" data-drawer-keep className={className} onClick={() => openAsk()} aria-haspopup="dialog" aria-label={`Ask Krok: ${ASK_PLACEHOLDER}`}>
      <Sparkle size={16} />
      <span data-ask="prompt-text">{ASK_PLACEHOLDER}</span>
      <span data-ask="prompt-go">Ask Krok</span>
      <AskDust n={3} />
    </button>
  );
}

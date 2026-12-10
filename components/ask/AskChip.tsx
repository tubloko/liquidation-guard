"use client";
// A small "✦ Ask" entry point on a position (Closest card, Kamino rows): opens the Ask panel with a question about that
// position, ready to edit, not sent (the free question is not spent by a click). Renders nothing while Ask is off.
import { Button } from "@/components/ui/Button";
import { Sparkle } from "@/components/ui/icons";
import { openAsk, useAskAvailable, useAskContext } from "@/lib/ask/bus";

/** `owner`: the position's wallet; the chip shows only on that wallet's own page (the panel can read it there). */
export default function AskChip({ question, rowId, owner, label = "Ask" }: { question: string; rowId?: string; owner?: string; label?: string }) {
  const on = useAskAvailable();
  const ctx = useAskContext();
  if (!on || (owner && ctx.wallet !== owner)) return null;
  return (
    <Button variant="ghost" size="xs" data-ask="chip" data-drawer-keep onClick={() => openAsk({ question, rowId })} aria-label={`Ask Krok: ${question}`} title={question}>
      <Sparkle size={13} />
      <span data-ask="chip-text">{label}</span>
    </Button>
  );
}

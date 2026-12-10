"use client";
// The progress line while an answer is on its way ("Reading your Kamino position…"): a pulsing sparkle, the text with
// a shimmer running through it and a thin running bar (ask.css; all three are static under Reduce motion).
import { Sparkle } from "@/components/ui/icons";

export default function AskProgress({ text }: { text: string }) {
  return (
    <div role="status" className="flex flex-col gap-2 text-[13px] text-muted" data-ask="progress">
      <p className="flex items-center gap-2">
        <Sparkle size={14} /> <span data-ask="progress-text">{text}</span>
      </p>
      <span data-ask="progress-bar" aria-hidden />
    </div>
  );
}

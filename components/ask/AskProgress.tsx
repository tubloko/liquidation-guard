"use client";
// The progress line while an answer is on its way ("Reading your Kamino position…").
import { Spinner } from "@/components/ui/icons";

export default function AskProgress({ text }: { text: string }) {
  return (
    <p role="status" className="flex items-center gap-2 text-[13px] text-muted" data-ask="progress">
      <Spinner size={14} /> {text}
    </p>
  );
}

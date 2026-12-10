"use client";
// The answer: streamed text while it arrives, then the same text with its numbers marked by the server's number guard
// (lib/ask/guard.ts): a tool number shows its source on hover, an AI estimate is dotted, an unmatched number is flagged.
import { Fragment } from "react";
import { SOURCE_LABEL, type AskSource, type NumberMark } from "@/lib/ask/shared";

const TITLE: Record<NumberMark["status"], string> = {
  tool: SOURCE_LABEL.calc,
  user: "From your question",
  estimate: SOURCE_LABEL.estimate,
  unmatched: "Not from a calculator: check it",
};

export function markTitle(m: NumberMark, sources: AskSource[]): string {
  if (m.status !== "tool") return TITLE[m.status];
  const s = sources.find((x) => x.id === m.source);
  return [m.kind === "fetched" ? SOURCE_LABEL.fetched : SOURCE_LABEL.calc, s?.name].filter(Boolean).join(" · ");
}

export default function AskAnswer({ text, marks, sources, streaming }: { text: string; marks: NumberMark[] | null; sources: AskSource[]; streaming: boolean }) {
  const parts: React.ReactNode[] = [];
  if (marks) {
    let at = 0;
    marks.forEach((m, i) => {
      if (m.start > at) parts.push(<Fragment key={`t${i}`}>{text.slice(at, m.start)}</Fragment>);
      parts.push(
        <span key={`m${i}`} data-ask-mark={m.status} title={markTitle(m, sources)}>
          {text.slice(m.start, m.end)}
        </span>,
      );
      at = m.end;
    });
    if (at < text.length) parts.push(<Fragment key="end">{text.slice(at)}</Fragment>);
  }
  return (
    <div className="whitespace-pre-wrap text-[15px] leading-relaxed" data-ask="answer" aria-live="polite" aria-busy={streaming}>
      {marks ? parts : text}
    </div>
  );
}

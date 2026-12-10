"use client";
// Source labels under an answer (owner 2026-12-10: every number labelled by source): Krok Labs calculator (with what
// it read and when), Fetched now (chain values), AI estimate, and a flag when a number matched nothing.
import { Badge, Chip } from "@/components/ui/primitives";
import { SOURCE_LABEL, type AskSource, type NumberMark } from "@/lib/ask/shared";

const hhmm = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

export default function AskSources({ sources, marks }: { sources: AskSource[]; marks: NumberMark[] }) {
  const used = new Set(marks.map((m) => (m.status === "tool" ? m.kind : m.status)));
  const calc = sources.filter((s) => marks.some((m) => m.status === "tool" && m.kind === "calc" && m.source === s.id));
  const fetched = sources.filter((s) => marks.some((m) => m.status === "tool" && m.kind === "fetched" && m.source === s.id));
  if (!calc.length && !fetched.length && !used.has("estimate") && !used.has("unmatched")) return null;
  return (
    <ul className="flex flex-wrap gap-2" aria-label="Sources" data-ask="sources">
      {calc.map((s) => (
        <li key={`c${s.id}`}>
          <Chip>
            {SOURCE_LABEL.calc} · {s.name} · <span className="num">{hhmm(s.at)}</span>
          </Chip>
        </li>
      ))}
      {fetched.length > 0 && (
        <li>
          <Chip>
            {SOURCE_LABEL.fetched} · chain <span className="num">{hhmm(fetched[0].at)}</span>
          </Chip>
        </li>
      )}
      {used.has("estimate") && (
        <li>
          <Chip>{SOURCE_LABEL.estimate}</Chip>
        </li>
      )}
      {used.has("unmatched") && (
        <li>
          <Badge level="watch">Unchecked number</Badge>
        </li>
      )}
    </ul>
  );
}

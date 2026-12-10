"use client";
// Web pages an answer's numbers came from (web_search / web_fetch): title and link, one line each. Plain styling: the
// designer pass restyles it (data-ask="web-sources").
import type { AskSource, NumberMark } from "@/lib/ask/shared";

const host = (u: string) => {
  try {
    return new URL(u).hostname.replace(/^www\./, "");
  } catch {
    return u;
  }
};

export default function AskWebSources({ sources, marks }: { sources: AskSource[]; marks: NumberMark[] }) {
  const web = sources.filter((s) => s.kind === "web" && s.url);
  if (!web.length) return null;
  const cited = new Set(marks.filter((m) => m.kind === "web").map((m) => m.source));
  const shown = web.filter((s) => cited.has(s.id)).length ? web.filter((s) => cited.has(s.id)) : web;
  return (
    <ul className="flex flex-col gap-1 text-[13px]" aria-label="Web sources" data-ask="web-sources">
      {shown.slice(0, 6).map((s) => (
        <li key={s.id} className="min-w-0 truncate">
          <a href={s.url} target="_blank" rel="noreferrer nofollow" className="underline underline-offset-2">
            {s.name || host(s.url!)}
          </a>{" "}
          <span className="text-muted">{host(s.url!)}</span>
        </li>
      ))}
    </ul>
  );
}

"use client";
// Web pages an answer's numbers came from (web_search / web_fetch): after the "From the web" label, one compact link
// chip per page: the domain first (what the reader judges a source by), then the page title, cut short (ask.css).
import { External } from "@/components/ui/icons";
import { SOURCE_LABEL, type AskSource, type NumberMark } from "@/lib/ask/shared";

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
    <ul className="flex flex-wrap items-center gap-2" aria-label="Web sources" data-ask="web-sources">
      <li data-ask="web-label" aria-hidden>
        {SOURCE_LABEL.web}
      </li>
      {shown.slice(0, 6).map((s) => {
        const h = host(s.url!);
        return (
          <li key={s.id} className="min-w-0">
            <a href={s.url} target="_blank" rel="noreferrer nofollow" data-ask="web-source" title={s.name || h}>
              <span data-ask="web-host">{h}</span>
              {s.name && s.name !== h && <span data-ask="web-title">{s.name}</span>}
              <External size={11} />
            </a>
          </li>
        );
      })}
    </ul>
  );
}

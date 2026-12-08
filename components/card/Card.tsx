"use client";
// Waterline card shell (SPEC §2.4, §3): header (icon chip, title, venue tag, age/status, info button), risk rail
// (only when the card carries a level), body. No footer (copy review 2026-12-08): how a number is made sits behind
// the header's "i" button (InfoPopover) and on /method. One generic state overlay for every card:
//   live     the body (the one live signal is in the page head; cards show an age or a stale badge)
//   loading  skeleton blocks in the body, the header stays (first load only; refreshes never show skeletons)
//   empty    one line: icon · sentence (+ one action)
//   error    one line: warning icon · what failed · what may be missing · Retry; never a guessed number
//   stale    amber "stale · 7 h" badge, the body desaturated (applied once, not animated)
//   planned  dashed card for a feature whose data source does not exist yet (R7); no sample numbers
// Board seams: `id` gives the card its view-transition name (c-<id>) and data-card; `size` maps to grid columns;
// `tools` is the header slot the customise mode will fill (resize / hide / handle), unused for now.
import { useId, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import type { RiskLevel } from "@/components/ui/risk";
import { Alert, Eye, Hourglass, Reset } from "@/components/ui/icons";
import InfoPopover from "@/components/ui/InfoPopover";

export type CardState = "live" | "idle" | "loading" | "empty" | "error" | "stale" | "planned";
export type CardSize = "s" | "m" | "l";

export interface CardProps {
  id?: string;
  title: string;
  icon?: ReactNode;
  /** Venue / scope tag next to the title (mono, uppercase). */
  venue?: string;
  size?: CardSize;
  /** Risk level carried by the card: draws the rail (breathes for watch / danger). */
  level?: RiskLevel;
  state?: CardState;
  /** Right side of the header in the live / idle states, e.g. an age ("12 s"). */
  age?: ReactNode;
  /** Text of the stale badge, e.g. "7 h" -> "stale · 7 h". */
  staleFor?: string;
  /** Headline + sentence of the empty / error / planned states. */
  message?: { title?: string; text: ReactNode; action?: ReactNode };
  onRetry?: () => void;
  /** How this number is made: the text of the header's info popover (with a link to /method). */
  provenance?: ReactNode;
  /** Section of /method the popover links to. */
  anchor?: string;
  /** Amber strip above the body while it is shown (live / idle / stale): a partial failure the numbers below do not cover. */
  notice?: ReactNode;
  /** Header slot for card tools (customise mode). */
  tools?: ReactNode;
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
  /** Position on the board, for the staggered deal-in. */
  index?: number;
}

const spotlight = (e: PointerEvent<HTMLElement>) => {
  if (e.pointerType !== "mouse") return;
  const el = e.currentTarget, r = el.getBoundingClientRect();
  el.style.setProperty("--mx", `${e.clientX - r.left}px`);
  el.style.setProperty("--my", `${e.clientY - r.top}px`);
};

export default function Card({ id, title, icon, venue, size, level, state = "idle", age, staleFor, message, onRetry, provenance, anchor, notice, tools, children, className = "", style, index }: CardProps) {
  const hid = useId();
  return (
    <article
      className={`wcard ${className}`}
      data-card={id}
      data-size={size}
      data-level={level}
      data-state={state}
      aria-labelledby={hid}
      aria-busy={state === "loading" || undefined}
      onPointerMove={spotlight}
      style={{ ...(id ? { viewTransitionName: `c-${id}` } : null), ...(index !== undefined ? { ["--i" as string]: index } : null), ...style }}
    >
      <header className="wcard-h">
        {icon && <span className="wcard-ic">{icon}</span>}
        <h2 id={hid}>{title}</h2>
        {venue && <span className="wcard-venue">{venue}</span>}
        <span className="wcard-age">
          {state === "stale" ? (
            <span className="badge" data-level="watch">
              <Alert size={12} strokeWidth={2.2} /> stale{staleFor ? ` · ${staleFor}` : ""}
            </span>
          ) : state === "planned" ? (
            <span className="badge" data-level="unknown">
              <Hourglass size={12} strokeWidth={2.2} /> Planned
            </span>
          ) : state === "live" ? (
            age
          ) : state === "idle" ? (
            age
          ) : null}
          {provenance && <InfoPopover label={title} anchor={anchor}>{provenance}</InfoPopover>}
          {tools}
        </span>
      </header>
      <div className="wcard-b">
        {state === "loading" ? (
          <div className="wcard-state" role="status">
            <span className="sr-only">Loading {title}…</span>
            <div className="skeleton h-7 w-[45%]" />
            <div className="skeleton h-3.5 w-[80%]" />
            <div className="skeleton min-h-10 flex-1" />
          </div>
        ) : state === "empty" ? (
          <div className="wcard-state">
            <Eye size={16} />
            <span>
              {message?.title && <b>{message.title}. </b>}
              {message?.text ?? "Nothing here yet."}
            </span>
            {message?.action}
          </div>
        ) : state === "error" ? (
          <div className="wcard-state" role="alert">
            <Alert size={16} className="text-danger" />
            <span>
              <b>{message?.title ?? `Could not read ${venue ?? title}`}. </b>
              {message?.text ?? "Positions may be missing. Retrying."}
            </span>
            {message?.action ??
              (onRetry && (
                <button className="btn btn-sm" onClick={onRetry}>
                  <Reset size={13} /> Retry
                </button>
              ))}
          </div>
        ) : state === "planned" ? (
          <div className="wcard-state">
            <Hourglass size={16} />
            <span>
              {message?.title && <b>{message.title}. </b>}
              {message?.text ?? "Planned."}
            </span>
            {message?.action}
          </div>
        ) : (
          <>
            {notice && (
              <div role="status" data-level="watch" className="wcard-notice">
                <Alert size={14} className="lvl-text mt-0.5 shrink-0" />
                <div className="min-w-0 flex-1">{notice}</div>
              </div>
            )}
            {children}
          </>
        )}
      </div>
    </article>
  );
}

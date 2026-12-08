"use client";
// The one place a card explains itself (copy review 2026-12-08, rule 4): an "i" button that opens a small panel
// with how the number is made and a link to the Method page. A disclosure, not a tooltip: reachable by Tab, opened
// by Enter / Space / click, closed by Escape or a click outside; the panel is announced (aria-expanded + aria-controls).
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { TLink } from "@/components/ui/RouteTransition";
import { Alert, Close, Info } from "@/components/ui/icons";

export default function InfoPopover({ label, children, anchor, className = "" }: { /** What the note is about: "How <label> is computed". */ label: string; children: ReactNode; /** Section id on /method. */ anchor?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLSpanElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      btn.current?.focus();
    };
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [open]);
  return (
    <span ref={root} className={`info ${className}`} data-open={open || undefined}>
      <button ref={btn} type="button" className="info-btn" aria-expanded={open} aria-controls={id} aria-label={`How ${label} is computed`} title="How this is computed" onClick={() => setOpen((o) => !o)} data-testid="info-button">
        <Info size={14} />
      </button>
      {open && (
        <span id={id} role="note" className="info-pop" data-testid="info-pop">
          <span className="min-w-0 flex-1">
            {children}{" "}
            <TLink href={anchor ? `/method#${anchor}` : "/method"} className="info-link">
              Method
            </TLink>
          </span>
          <button type="button" className="info-x" aria-label="Close" onClick={() => (setOpen(false), btn.current?.focus())}>
            <Close size={12} />
          </button>
        </span>
      )}
    </span>
  );
}

/** A safety line: amber icon, ink text, 13 px. The only prose tier in a card besides data (copy review, rule 6). */
export function WarnLine({ children, className = "", ...rest }: { children: ReactNode; className?: string } & React.HTMLAttributes<HTMLParagraphElement>) {
  return (
    <p className={`warnline ${className}`} {...rest}>
      <Alert size={14} className="warnline-ic" />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

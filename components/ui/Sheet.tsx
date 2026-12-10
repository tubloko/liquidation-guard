"use client";
// Modal shells (elevation 3, docs/ui-components.md): a dimmed backdrop (a click on it closes) and one floating panel
// (.card[role=dialog]: --elev-3, the sheet-in rise). Callers keep their own Escape / scroll-lock effects.
// Focus (useFocusContain): Tab and Shift+Tab stay inside the panel (from outside, Tab enters it at the first control),
// and on close focus goes back to the control that opened it. Opening does not move focus by itself (no ring drawn
// around the panel); a sheet that wants a field focused does that itself.
//   Dialog  centred box with padding, scrolls as a whole (RPC settings)
//   Sheet   bottom sheet on phones, centred on wider screens; grabber, header (heading + close), body scrolls
//           inside (add collateral, Kamino actions). `locked` (e.g. while signing) disables both ways to close.
import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { Button } from "./Button";
import { Close } from "./icons";

interface ShellProps {
  /** id of the heading inside `heading` (aria-labelledby). */
  labelledBy: string;
  /** The h2 (and, in a sheet, the line under it). */
  heading: ReactNode;
  onClose: () => void;
  locked?: boolean;
  children: ReactNode;
  "data-testid"?: string;
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function useFocusContain(panel: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const el = panel.current;
    if (!el) return;
    const opener = document.activeElement instanceof HTMLElement && !el.contains(document.activeElement) ? document.activeElement : null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const items = [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => x.getClientRects().length > 0);
      if (!items.length) return;
      const first = items[0], last = items[items.length - 1], at = document.activeElement;
      if (!el.contains(at)) (e.preventDefault(), (e.shiftKey ? last : first).focus());
      else if (!e.shiftKey && at === last) (e.preventDefault(), first.focus());
      else if (e.shiftKey && at === first) (e.preventDefault(), last.focus());
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      const at = document.activeElement;
      if (opener?.isConnected && (!at || at === document.body || el.contains(at))) opener.focus({ preventScroll: true });
    };
  }, [panel]);
}

function Backdrop({ z, onClose, locked, children }: { z: "z-40" | "z-50"; onClose: () => void; locked?: boolean; children: ReactNode }) {
  return (
    <div className={`fade-in fixed inset-0 ${z} flex items-end justify-center bg-black/60 backdrop-blur-sm sm:items-center sm:p-4`} onClick={(e) => e.target === e.currentTarget && !locked && onClose()}>
      {children}
    </div>
  );
}

export function Dialog({ labelledBy, heading, onClose, locked, children, ...rest }: ShellProps) {
  const panel = useRef<HTMLDivElement>(null);
  useFocusContain(panel);
  return (
    <Backdrop z="z-50" onClose={onClose} locked={locked}>
      <div ref={panel} role="dialog" aria-modal="true" aria-labelledby={labelledBy} className="card sheet-in max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-b-none p-5 sm:rounded-b-[var(--radius)]" {...rest}>
        <div className="flex items-start justify-between gap-3">
          {heading}
          <Button variant="ghost" icon onClick={onClose} aria-label="Close" disabled={locked}>
            <Close size={18} />
          </Button>
        </div>
        {children}
      </div>
    </Backdrop>
  );
}

export function Sheet({ labelledBy, heading, onClose, locked, children, ...rest }: ShellProps) {
  const panel = useRef<HTMLDivElement>(null);
  useFocusContain(panel);
  return (
    <Backdrop z="z-40" onClose={onClose} locked={locked}>
      <div ref={panel} role="dialog" aria-modal="true" aria-labelledby={labelledBy} className="card sheet-in flex max-h-[94dvh] w-full max-w-xl flex-col overflow-hidden rounded-b-none sm:max-h-[90vh] sm:rounded-b-[var(--radius)]" {...rest}>
        <div className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-line-strong sm:hidden" aria-hidden />
        <div className="flex items-start justify-between gap-3 px-4 pt-3 sm:px-5 sm:pt-5">
          <div className="min-w-0">{heading}</div>
          <Button variant="ghost" icon className="shrink-0" onClick={onClose} aria-label="Close" disabled={locked}>
            <Close size={18} />
          </Button>
        </div>
        {children}
      </div>
    </Backdrop>
  );
}

/**
 * Drawer: a panel on the right edge (wider screens; phones use Sheet). No dimmed backdrop: the page stays visible and
 * clickable. A pointer press outside the panel (except on an element marked data-drawer-keep, e.g. the control that
 * opens it) and Escape close it; Tab stays inside; focus returns to the opener on close.
 */
export function Drawer({ labelledBy, heading, onClose, locked, children, ...rest }: ShellProps) {
  const panel = useRef<HTMLDivElement>(null);
  useFocusContain(panel);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !locked && onClose();
    const onDown = (e: PointerEvent) => {
      const t = e.target;
      if (locked || !(t instanceof Element) || panel.current?.contains(t) || t.closest("[data-drawer-keep]")) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown, true);
    };
  }, [onClose, locked]);
  return (
    <div ref={panel} role="dialog" aria-modal="true" aria-labelledby={labelledBy} className="card drawer-in fixed top-0 right-0 bottom-0 z-40 flex w-[420px] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-r-none" {...rest}>
      <div className="flex items-start justify-between gap-3 px-5 pt-5">
        <div className="min-w-0">{heading}</div>
        <Button variant="ghost" icon className="shrink-0" onClick={onClose} aria-label="Close" disabled={locked}>
          <Close size={18} />
        </Button>
      </div>
      {children}
    </div>
  );
}

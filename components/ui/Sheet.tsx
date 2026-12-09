"use client";
// Modal shells (elevation 3, docs/ui-components.md): a dimmed backdrop (a click on it closes) and one floating panel
// (.card[role=dialog]: --elev-3, the sheet-in rise). Callers keep their own Escape / scroll-lock effects.
//   Dialog  centred box with padding, scrolls as a whole (RPC settings)
//   Sheet   bottom sheet on phones, centred on wider screens; grabber, header (heading + close), body scrolls
//           inside (add collateral, Kamino actions). `locked` (e.g. while signing) disables both ways to close.
import type { ReactNode } from "react";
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

function Backdrop({ z, onClose, locked, children }: { z: "z-40" | "z-50"; onClose: () => void; locked?: boolean; children: ReactNode }) {
  return (
    <div className={`fade-in fixed inset-0 ${z} flex items-end justify-center bg-black/60 backdrop-blur-sm sm:items-center sm:p-4`} onClick={(e) => e.target === e.currentTarget && !locked && onClose()}>
      {children}
    </div>
  );
}

export function Dialog({ labelledBy, heading, onClose, locked, children, ...rest }: ShellProps) {
  return (
    <Backdrop z="z-50" onClose={onClose} locked={locked}>
      <div role="dialog" aria-modal="true" aria-labelledby={labelledBy} className="card sheet-in max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-b-none p-5 sm:rounded-b-[var(--radius)]" {...rest}>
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
  return (
    <Backdrop z="z-40" onClose={onClose} locked={locked}>
      <div role="dialog" aria-modal="true" aria-labelledby={labelledBy} className="card sheet-in flex max-h-[94dvh] w-full max-w-xl flex-col overflow-hidden rounded-b-none sm:max-h-[90vh] sm:rounded-b-[var(--radius)]" {...rest}>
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

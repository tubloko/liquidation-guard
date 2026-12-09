"use client";
// Card-level surfaces (elevation 1, docs/UI-RULES.md "Depth instead of lines") and the pointer spotlight they share.
//   variant card   the Waterline card (.wcard: 18 px radius, flex column, container queries) — board, landing, /map
//   variant panel  the plain panel (.card: 12 px radius, no layout of its own) — hero map, Wallets list, waitlist
// Every Surface gets the spotlight: an accent glow under the pointer (::before, opacity on hover; position from
// --mx / --my). Mouse pointers only (hover-capable; touch and pen never set it), off under Reduce motion (the in-app
// switch and the system setting: CSS hides the layer, the hook skips the work). Per move: at most one rect read and
// two custom properties per animation frame, nothing else. Tiles, wells and rows inside a card and floating layers
// (dialogs, sheets, popovers: elevation 3) are not Surfaces and get no spotlight.
import { useCallback, useEffect, useRef, type ComponentPropsWithRef, type PointerEvent } from "react";
import { isReducedMotion } from "@/lib/ui/motion";

/** onPointerMove handler that moves the spotlight of its element (rAF-throttled). */
export function useSpotlight<T extends HTMLElement = HTMLElement>(): (e: PointerEvent<T>) => void {
  const raf = useRef(0);
  const last = useRef<{ el: T; x: number; y: number } | null>(null);
  useEffect(() => () => cancelAnimationFrame(raf.current), []);
  return useCallback((e: PointerEvent<T>) => {
    if (e.pointerType !== "mouse" || isReducedMotion()) return;
    last.current = { el: e.currentTarget, x: e.clientX, y: e.clientY };
    if (raf.current) return;
    raf.current = requestAnimationFrame(() => {
      raf.current = 0;
      const p = last.current;
      if (!p) return;
      const r = p.el.getBoundingClientRect();
      p.el.style.setProperty("--mx", `${p.x - r.left}px`);
      p.el.style.setProperty("--my", `${p.y - r.top}px`);
    });
  }, []);
}

type SurfaceTag = "article" | "section" | "div" | "aside" | "button";
export type SurfaceProps = {
  as?: SurfaceTag;
  variant?: "card" | "panel";
  /** No surface at all (the same element inside another card, e.g. a panel that is also used as a card body). */
  plain?: boolean;
} & ComponentPropsWithRef<"div">;

export function Surface({ as = "div", variant = "card", plain = false, className, onPointerMove, ...rest }: SurfaceProps) {
  const spot = useSpotlight<HTMLDivElement>();
  const Tag = as as "div";
  if (plain) return <Tag className={className} onPointerMove={onPointerMove} {...rest} />;
  const base = variant === "card" ? "wcard" : "card spot";
  return (
    <Tag
      className={className ? `${base} ${className}` : base}
      onPointerMove={(e) => {
        onPointerMove?.(e);
        spot(e);
      }}
      {...rest}
    />
  );
}

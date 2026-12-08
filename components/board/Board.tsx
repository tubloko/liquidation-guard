"use client";
// The board: a 12 / 6 / 2 column grid that renders the cards a layout lists, in order, at their sizes.
// Presets first (owner decision 2026-12-08): no drag, resize or hide here yet. Seams for the customise mode:
//   - the layout is plain data ({ order, sizes }); a reorder / resize / hide is a new layout through redeal();
//   - `tools(id)` puts controls into each card's header; cards carry data-card and a view-transition name;
//   - redeal() already animates any change of order, size or visibility, not only a preset switch.
import { forwardRef, useEffect, useState, type ReactNode } from "react";
import { sizeOf, type BoardLayout, type CardId } from "@/lib/layout/presets";
import { REGISTRY } from "@/components/card/registry";
import { prewarmRedeal } from "@/lib/ui/redeal";

interface Props {
  layout: BoardLayout;
  /** Customise seam: header controls per card. */
  tools?: (id: CardId) => ReactNode;
  label?: string;
  /** False until the stored layout was read (lib/hooks/useLayout.ts): a neutral skeleton is shown instead of dealing
   *  the default preset first and then jumping to the stored one. Default true (tests, server-rendered stories). */
  hydrated?: boolean;
}

const Board = forwardRef<HTMLDivElement, Props>(function Board({ layout, tools, label = "Cockpit cards", hydrated = true }, ref) {
  // M8 deal-in: only the first time the board opens; the class goes away so later changes are re-deals, not entries.
  const [enter, setEnter] = useState(true);
  useEffect(() => {
    if (!hydrated) return;
    const id = setTimeout(() => setEnter(false), 700 + layout.order.length * 45 + 50);
    // Once the deal-in is over and the page is idle: warm the view-transition path so the first re-deal is smooth.
    const idle = (window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    const warm = setTimeout(() => (idle ? idle(() => prewarmRedeal(), { timeout: 3000 }) : prewarmRedeal()), 700 + layout.order.length * 45 + 600);
    return () => {
      clearTimeout(id);
      clearTimeout(warm);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated]);
  if (!hydrated)
    return (
      <div ref={ref} className="board" role="region" aria-label={label} aria-busy="true" data-testid="board-skeleton">
        <span className="sr-only">Loading your board…</span>
        {(["m", "m", "l", "l"] as const).map((size, i) => (
          <div key={i} data-size={size} className="skeleton" style={{ height: size === "l" ? 260 : 200, borderRadius: "var(--radius-card)" }} />
        ))}
      </div>
    );
  return (
    <div ref={ref} className={`board ${enter ? "enter" : ""}`} role="region" aria-label={label} data-testid="board">
      {layout.order.map((id, i) => {
        const { Component } = REGISTRY[id];
        return <Component key={id} size={sizeOf(layout, id)} index={i} tools={tools?.(id)} />;
      })}
    </div>
  );
});
export default Board;

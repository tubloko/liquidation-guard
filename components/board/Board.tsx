"use client";
// The board: a 12 / 6 / 2 column grid that renders the cards a layout lists, in order, at their sizes.
// Presets first (owner decision 2026-12-08): no drag, resize or hide here yet. Seams for the customise mode:
//   - the layout is plain data ({ order, sizes }); a reorder / resize / hide is a new layout through redeal();
//   - `tools(id)` puts controls into each card's header; cards carry data-card and a view-transition name;
//   - redeal() already animates any change of order, size or visibility, not only a preset switch.
import { forwardRef, useEffect, useState, type ReactNode } from "react";
import { sizeOf, type BoardLayout, type CardId } from "@/lib/layout/presets";
import { REGISTRY } from "@/components/card/registry";

interface Props {
  layout: BoardLayout;
  /** Customise seam: header controls per card. */
  tools?: (id: CardId) => ReactNode;
  label?: string;
}

const Board = forwardRef<HTMLDivElement, Props>(function Board({ layout, tools, label = "Cockpit cards" }, ref) {
  // M8 deal-in: only the first time the board opens; the class goes away so later changes are re-deals, not entries.
  const [enter, setEnter] = useState(true);
  useEffect(() => {
    const id = setTimeout(() => setEnter(false), 700 + layout.order.length * 45 + 50);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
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

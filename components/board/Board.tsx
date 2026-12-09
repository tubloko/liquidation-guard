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
import { Plus } from "@/components/ui/icons";
import { Button } from "@/components/ui/Button";

interface Props {
  layout: BoardLayout;
  /** Customise seam: header controls per card. */
  tools?: (id: CardId) => ReactNode;
  label?: string;
  /** Cards of the layout that are not dealt yet (phones start with fewer); listed under the board. */
  more?: CardId[];
  /** Deal one card from the list, or all of them without an argument. */
  onReveal?: (id?: CardId) => void;
  /** False until the stored layout was read (lib/hooks/useLayout.ts): a neutral skeleton is shown instead of dealing
   *  the default preset first and then jumping to the stored one. Default true (tests, server-rendered stories). */
  hydrated?: boolean;
}

const Board = forwardRef<HTMLDivElement, Props>(function Board({ layout, tools, label = "Cockpit cards", hydrated = true, more, onReveal }, ref) {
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
          <div key={i} data-size={size} className={`skeleton rounded-[var(--radius-card)] ${size === "l" ? "h-[260px]" : "h-[200px]"}`} />
        ))}
      </div>
    );
  return (
    <>
      <div ref={ref} className={`board ${enter ? "enter" : ""}`} role="region" aria-label={label} data-testid="board">
        {layout.order.map((id, i) => {
          const { Component } = REGISTRY[id];
          return <Component key={id} size={sizeOf(layout, id)} index={i} tools={tools?.(id)} />;
        })}
      </div>
      {more && more.length > 0 && (
        <section className="more-cards" aria-label="More cards" data-testid="more-cards">
          <div className="flex items-center justify-between gap-2">
            <h2 className="eyebrow">More cards · {more.length}</h2>
            <Button variant="ghost" size="sm" onClick={() => onReveal?.()}>
              Show all
            </Button>
          </div>
          <ul className="flex flex-col gap-1.5">
            {more.map((id) => {
              const c = REGISTRY[id];
              return (
                <li key={id}>
                  <button className="wl w-full text-left" onClick={() => onReveal?.(id)} data-more={id}>
                    <span className="wcard-ic">{c.icon}</span>
                    <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{c.title}</span>
                    <span className="wcard-venue">{c.venue}</span>
                    <Plus size={14} className="shrink-0 text-muted" />
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </>
  );
});
export default Board;

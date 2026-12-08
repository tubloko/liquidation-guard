// M9 preset re-deal: every card glides / resizes to its new cell in one 460 ms movement; leaving cards fade.
// Two techniques, same call site (SPEC §8.3 stopping rule):
//   "vt"   View Transitions API, one name per card (c-<id>). The browser snapshots each card and animates the
//          snapshots on the compositor.
//   "flip" FLIP via WAAPI: measure, update, animate each remaining card's transform from its old cell (transform
//          only, real DOM). Cards that enter fade in; cards that leave are removed at once.
// Reduced motion, or a browser without the API in "vt" mode: instant swap (the same code path, so always exercised).
// While a re-deal runs, live ticks are held (lib/ui/tickGate.ts, SPEC R1).
import { isReducedMotion } from "./motion";
import { tickGate } from "./tickGate";

export type RedealTechnique = "vt" | "flip";
/** Kept technique; see docs/design/2026-12-08-redesign/MEASUREMENTS.md for the 4x-CPU trace behind the choice. */
export const REDEAL_TECHNIQUE: RedealTechnique = "vt";
export const REDEAL_MS = 460;
const EASE = "cubic-bezier(0.2, 0.8, 0.2, 1)";

/** User-timing marks (start: click handled; ready: first animated frame can be produced; end: motion finished). */
const mark = (name: string) => {
  try {
    performance.mark(name);
  } catch {}
};

type VT = { finished: Promise<void>; ready: Promise<void>; updateCallbackDone?: Promise<void>; skipTransition?: () => void };
type VTDocument = Document & { startViewTransition?: (cb: () => void) => VT; activeViewTransition?: unknown };

/**
 * A view transition rejects its promises when it is skipped or aborted (the tab goes to the background mid-way:
 * "InvalidStateError: ... Document hidden"; a newer transition starts; the window is resized). That is not an error
 * for us: the DOM update has happened either way. Every promise gets a handler so none is reported as unhandled.
 */
export function quietTransition<T extends { finished: Promise<unknown>; ready?: Promise<unknown>; updateCallbackDone?: Promise<unknown> }>(t: T): T {
  t.ready?.catch(() => {});
  t.updateCallbackDone?.catch(() => {});
  t.finished.catch(() => {});
  return t;
}

/**
 * Run `update` (which must change the DOM synchronously, e.g. flushSync(setState)) as a re-deal of the cards
 * inside `board`. Resolves when the motion finished.
 */
export function redeal(board: HTMLElement | null, update: () => void, technique: RedealTechnique = REDEAL_TECHNIQUE): Promise<void> {
  if (typeof document === "undefined" || !board || isReducedMotion()) {
    update();
    return Promise.resolve();
  }
  mark("redeal:start");
  const done = (technique === "flip" ? flip(board, update) : viewTransition(update)).then(() => mark("redeal:end"));
  tickGate.hold(done);
  return done;
}

function viewTransition(update: () => void): Promise<void> {
  const doc = document as VTDocument;
  if (!doc.startViewTransition) {
    update();
    return Promise.resolve();
  }
  const t = quietTransition(doc.startViewTransition(update));
  t.ready.then(() => mark("redeal:ready"), () => {});
  return t.finished.catch(() => {});
}

/**
 * Warm-up: the first view transition of a page pays for the browser's snapshot path once (measured: the only
 * re-deal that dropped frames was the first after load). Run one empty transition while the page is idle and skip it
 * as soon as the snapshot is taken: nothing moves on screen. No-op under reduced motion, in "flip" mode, without the
 * API, or while another transition runs.
 */
export function prewarmRedeal(technique: RedealTechnique = REDEAL_TECHNIQUE): void {
  if (typeof document === "undefined" || technique !== "vt" || isReducedMotion()) return;
  const doc = document as VTDocument;
  if (!doc.startViewTransition || doc.activeViewTransition || tickGate.busy()) return;
  try {
    const t = quietTransition(doc.startViewTransition(() => {}));
    t.ready.then(() => t.skipTransition?.(), () => {});
    tickGate.hold(t.finished.catch(() => {}));
  } catch {}
}

const cards = (board: HTMLElement) => [...board.querySelectorAll<HTMLElement>(":scope > [data-card]")];

function flip(board: HTMLElement, update: () => void): Promise<void> {
  const before = new Map(cards(board).map((c) => [c.dataset.card!, c.getBoundingClientRect()]));
  update();
  const anims: Animation[] = [];
  for (const c of cards(board)) {
    const o = before.get(c.dataset.card!);
    if (!o) {
      anims.push(c.animate([{ opacity: 0, transform: "translateY(14px)" }, { opacity: 1, transform: "none" }], { duration: REDEAL_MS, easing: EASE }));
      continue;
    }
    const n = c.getBoundingClientRect();
    const dx = o.left - n.left, dy = o.top - n.top, sx = n.width ? o.width / n.width : 1;
    if (!dx && !dy && sx === 1) continue;
    // Width changes (S/M/L) are shown as a horizontal scale from the old width; height follows the content.
    anims.push(c.animate([{ transformOrigin: "0 0", transform: `translate(${dx}px,${dy}px) scaleX(${sx})` }, { transformOrigin: "0 0", transform: "none" }], { duration: REDEAL_MS, easing: EASE }));
  }
  mark("redeal:ready");
  return Promise.all(anims.map((a) => a.finished.catch(() => {}))).then(() => {});
}

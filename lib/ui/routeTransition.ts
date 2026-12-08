// M7 route morph on stable React (SPEC R3, revised): our own links wrap the navigation in
// document.startViewTransition. The browser snapshots the old page, the callback starts the navigation and waits
// until the new route has committed (RouteTransition in the layout reports the path change), then the new page is
// snapshotted and the two cross-fade; elements that keep a view-transition-name across pages morph (the map card,
// c-map). No experimental React channel and no framework flag.
// Fallbacks, all the same plain navigation: reduced motion, no View Transitions API, a transition already running,
// modified clicks (new tab), and history navigation (back / forward are never wrapped: they stay instant).
import { isReducedMotion } from "./motion";
import { tickGate } from "./tickGate";
import { quietTransition } from "./redeal";

/** Longest wait for the new route before the transition is released anyway (the page then simply appears). */
export const ROUTE_WAIT_MS = 1500;

type VTDocument = Document & { startViewTransition?: (cb: () => void | Promise<void>) => { finished: Promise<void>; ready: Promise<void> }; activeViewTransition?: unknown };

let waiting: (() => void) | null = null;

// Scroll position on a new route. A navigation we (or a plain link) started must land at the top of the new page;
// the App Router only scrolls when it judges the new segment out of view, which a sticky header and a tall sticky
// story defeat (the cockpit opened 1,250 px down). History navigation (back / forward) is left to the browser's own
// scroll restoration.
let historyNavigation = false;
/** Call on "popstate": the next route commit is a history navigation. */
export function noteHistoryNavigation(): void {
  historyNavigation = true;
  // A popstate that changes no path (a #hash) commits no route: do not let the note leak into the next navigation.
  setTimeout(() => (historyNavigation = false), 1000);
}
/** True when the route that just committed should start at the top (i.e. it was not a history navigation). */
export function shouldScrollTop(hash: string): boolean {
  const history = historyNavigation;
  historyNavigation = false;
  return !history && !hash;
}

/** Called by <RouteTransition> after a route with a new path has committed. */
export function routeCommitted(): void {
  const done = waiting;
  waiting = null;
  done?.();
}

export interface RouteEnv {
  reduced: () => boolean;
  /** document.startViewTransition, or undefined where the API does not exist. */
  start?: (cb: () => Promise<void>) => { finished: Promise<void>; ready?: Promise<void> };
  busy: () => boolean;
  /** Marks the document for the route CSS while the transition runs. */
  mark: (on: boolean) => void;
  hold: (done: Promise<unknown>) => void;
  wait: (ms: number) => Promise<void>;
}

const browserEnv = (): RouteEnv => {
  const doc = document as VTDocument;
  return {
    reduced: isReducedMotion,
    start: doc.startViewTransition ? (cb) => doc.startViewTransition!(cb) : undefined,
    busy: () => !!doc.activeViewTransition || tickGate.busy(),
    mark: (on) => (on ? (document.documentElement.dataset.vt = "route") : delete document.documentElement.dataset.vt),
    hold: (d) => tickGate.hold(d),
    wait: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
};

/**
 * Run `navigate` (router.push) as a view transition when possible; otherwise just run it. Returns true when a
 * transition was started. `samePath`: the navigation does not change the path, so no commit will be reported.
 */
export function navigateWithTransition(navigate: () => void, samePath = false, env: RouteEnv = browserEnv()): boolean {
  if (samePath || env.reduced() || !env.start || env.busy()) {
    navigate();
    return false;
  }
  env.mark(true);
  let t: { finished: Promise<void>; ready?: Promise<void> };
  try {
    t = env.start(() => {
      const committed = new Promise<void>((resolve) => (waiting = resolve));
      navigate();
      return Promise.race([committed, env.wait(ROUTE_WAIT_MS)]).then(() => {
        waiting = null;
      });
    });
  } catch {
    env.mark(false);
    navigate();
    return false;
  }
  quietTransition(t);
  const done = t.finished.then(() => {}, () => {}).then(() => env.mark(false));
  env.hold(done);
  return true;
}

// SPEC R1: a view transition snapshots every named card; a live tick that lands in the middle would show a stale
// frame (and restyle under the animation). Ticks are therefore held while a transition is active and the LATEST one
// is applied when it finishes. Pure (no DOM): lib/ui/redeal.ts marks transitions, lib/hooks/useLiveMarks.ts applies.
export interface TickGate {
  /** Mark a transition as running until `done` settles (resolves or rejects). */
  hold: (done: Promise<unknown>) => void;
  busy: () => boolean;
  /** Run `apply` now, or once no transition is running (held ones and the browser's own). A newer deferred tick replaces an older one. */
  run: (apply: () => void) => void;
}

export function createTickGate(externalBusy: () => boolean = () => false, later: (fn: () => void) => void = (fn) => setTimeout(fn, 50)): TickGate {
  let active = 0;
  let pending: (() => void) | null = null;
  let waiting = false;
  const busy = () => active > 0 || externalBusy();
  const flush = () => {
    if (!pending) return;
    if (busy()) {
      // Held by a transition this gate did not start (the browser's own): it gives no promise, so look again shortly.
      if (active === 0 && !waiting) {
        waiting = true;
        later(() => {
          waiting = false;
          flush();
        });
      }
      return;
    }
    const p = pending;
    pending = null;
    p();
  };
  return {
    hold(done) {
      active++;
      const end = () => {
        active--;
        flush();
      };
      done.then(end, end);
    },
    busy,
    run(apply) {
      if (!busy() && !pending) return apply();
      pending = apply;
      flush();
    },
  };
}

/** The app's one gate. `document.activeViewTransition` (where the browser has it) also counts as busy. */
export const tickGate = createTickGate(() => typeof document !== "undefined" && !!(document as Document & { activeViewTransition?: unknown }).activeViewTransition);

// SPEC R1: a view transition snapshots every named card; a live tick that lands in the middle would show a stale
// frame (and restyle under the animation). Ticks are therefore held while a transition is active and the LATEST one
// is applied when it finishes. Pure (no DOM): lib/ui/redeal.ts marks transitions, lib/hooks/useLiveMarks.ts applies.
export interface TickGate {
  /** Mark a transition as running until `done` settles (resolves or rejects). */
  hold: (done: Promise<unknown>) => void;
  busy: () => boolean;
  /** Run `apply` now, or once the running transition finished. A newer deferred tick replaces an older one. */
  run: (apply: () => void) => void;
}

export function createTickGate(externalBusy: () => boolean = () => false): TickGate {
  let active = 0;
  let pending: (() => void) | null = null;
  const flush = () => {
    if (active > 0 || !pending) return;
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
    busy: () => active > 0 || externalBusy(),
    run(apply) {
      if (active > 0) pending = apply;
      else apply();
    },
  };
}

/** The app's one gate. `document.activeViewTransition` (where the browser has it) also counts as busy. */
export const tickGate = createTickGate(() => typeof document !== "undefined" && !!(document as Document & { activeViewTransition?: unknown }).activeViewTransition);

// Reduced motion: one attribute on <html>, data-motion="reduce" | "full".
//   stored choice ("lg:motion" in localStorage, set by the header switch) wins; with no stored choice the system
//   setting (prefers-reduced-motion) decides. The inline script below runs in <head> before first paint, next to the
//   theme script; CSS and JS both read the attribute, so every effect has one switch (SPEC §5).
export const MOTION_KEY = "lg:motion";
export type MotionPref = "reduce" | "full";

export function resolveMotion(stored: string | null | undefined, systemReduce: boolean): MotionPref {
  if (stored === "reduce" || stored === "full") return stored;
  return systemReduce ? "reduce" : "full";
}

/** Runs in <head> before first paint (same rule as resolveMotion; tested against it). */
export const MOTION_SCRIPT = `(function(){var m=null;try{m=localStorage.getItem("${MOTION_KEY}")}catch(e){}var s=false;try{s=!!(window.matchMedia&&window.matchMedia("(prefers-reduced-motion: reduce)").matches)}catch(e){}document.documentElement.dataset.motion=m==="reduce"||m==="full"?m:s?"reduce":"full"})()`;

/** Effective setting on the client. Without the attribute (script did not run) the system setting applies. */
export function isReducedMotion(): boolean {
  if (typeof document === "undefined") return false;
  const m = document.documentElement.dataset.motion;
  if (m === "reduce") return true;
  if (m === "full") return false;
  return typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

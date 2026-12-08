"use client";
// The effective reduced-motion setting as React state: follows <html data-motion> (head script, header switch).
import { useSyncExternalStore } from "react";
import { isReducedMotion } from "./motion";

const subscribe = (fn: () => void) => {
  const obs = new MutationObserver(fn);
  obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-motion"] });
  return () => obs.disconnect();
};
/** False on the server and during hydration. */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, isReducedMotion, () => false);
}

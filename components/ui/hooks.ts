"use client";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { isReducedMotion } from "@/lib/ui/motion";

const useIso = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** Effective reduced-motion setting: the header switch if used, else the system setting (lib/ui/motion.ts). */
export const prefersReducedMotion = isReducedMotion;

/** Width of an element in CSS px (charts are drawn 1:1 in px so text stays readable on phones). */
export function useWidth<T extends HTMLElement>(fallback = 800): [React.RefObject<T | null>, number] {
  const ref = useRef<T | null>(null);
  const [w, setW] = useState(fallback);
  useIso(() => {
    const el = ref.current;
    if (!el) return;
    const set = () => setW((prev) => {
      const next = Math.max(240, Math.round(el.getBoundingClientRect().width));
      return next === prev ? prev : next;
    });
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/** True once the element has been on screen (stays true). Without IntersectionObserver: true at once. */
export function useSeen<T extends Element>(): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T | null>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return setSeen(true);
    const io = new IntersectionObserver((es) => {
      if (es.some((e) => e.isIntersecting)) {
        setSeen(true);
        io.disconnect();
      }
    }, { rootMargin: "80px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return [ref, seen];
}

/**
 * Animate a numeric state to a target (ease-out). Used for the slider "jump": the value itself travels, so every
 * derived number is exact at each frame and exact at the end. Instant under prefers-reduced-motion; a timer
 * guarantees the final value when requestAnimationFrame is throttled (background tab).
 */
export function useGlide(set: (v: number) => void, get: () => number, ms = 420) {
  const raf = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancel = useCallback(() => {
    cancelAnimationFrame(raf.current);
    clearTimeout(timer.current);
  }, []);
  useEffect(() => cancel, [cancel]);
  const glide = useCallback(
    (to: number) => {
      cancel();
      const from = get();
      if (prefersReducedMotion() || from === to) return set(to);
      const t0 = performance.now();
      const tick = (t: number) => {
        const k = Math.min(1, (t - t0) / ms);
        if (k >= 1) return;
        set(from + (to - from) * (1 - Math.pow(1 - k, 4)));
        raf.current = requestAnimationFrame(tick);
      };
      raf.current = requestAnimationFrame(tick);
      timer.current = setTimeout(() => {
        cancelAnimationFrame(raf.current);
        set(to);
      }, ms);
    },
    [cancel, get, set, ms],
  );
  return { glide, cancel };
}

/** A displayed number that eases to its new value (exact at rest). */
export function useTween(target: number | null, ms = 260): number | null {
  const [v, setV] = useState(target);
  const cur = useRef(target);
  useEffect(() => {
    const from = cur.current;
    if (target === null || from === null || prefersReducedMotion() || from === target) {
      cur.current = target;
      setV(target);
      return;
    }
    const t0 = performance.now();
    let raf = 0;
    const tick = (t: number) => {
      const k = Math.min(1, (t - t0) / ms);
      if (k >= 1) return;
      cur.current = from + (target - from) * (1 - Math.pow(1 - k, 3));
      setV(cur.current);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    const done = setTimeout(() => {
      cancelAnimationFrame(raf);
      cur.current = target;
      setV(target);
    }, ms);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(done);
    };
  }, [target, ms]);
  return v;
}

/** Copy text; returns [copied, copy]. */
export function useCopy(): [boolean, (text: string) => void] {
  const [copied, setCopied] = useState(false);
  const copy = useCallback((text: string) => {
    void navigator.clipboard?.writeText(text).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1400);
      },
      () => {},
    );
  }, []);
  return [copied, copy];
}

/** Escape closes; body scroll is locked while a modal is open. */
export function useModal(onClose: () => void, locked = false) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !locked && onClose();
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose, locked]);
}

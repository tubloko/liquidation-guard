"use client";
// Visible "Reduce motion" switch (owner decision 2026-12-08). The choice is stored in localStorage ("lg:motion") and
// applied before paint by the inline script in app/layout.tsx; with no stored choice the system setting is followed
// (and tracked while the page is open).
import { useEffect, useState } from "react";
import { MOTION_KEY, resolveMotion } from "@/lib/ui/motion";

const QUERY = "(prefers-reduced-motion: reduce)";
const stored = () => {
  try {
    return localStorage.getItem(MOTION_KEY);
  } catch {
    return null;
  }
};

export default function MotionToggle({ className = "", compact = false }: { className?: string; /** Knob only (phones); the label stays for screen readers. */ compact?: boolean }) {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    const root = document.documentElement;
    const sync = () => setReduce(root.dataset.motion === "reduce");
    sync();
    // Other switch instances (header + footer) and other tabs.
    const obs = new MutationObserver(sync);
    obs.observe(root, { attributes: true, attributeFilter: ["data-motion"] });
    const mq = window.matchMedia?.(QUERY);
    const apply = () => {
      root.dataset.motion = resolveMotion(stored(), !!mq?.matches);
    };
    const onStorage = (e: StorageEvent) => e.key === MOTION_KEY && apply();
    mq?.addEventListener?.("change", apply);
    window.addEventListener("storage", onStorage);
    return () => {
      obs.disconnect();
      mq?.removeEventListener?.("change", apply);
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  const flip = () => {
    const next = reduce ? "full" : "reduce";
    document.documentElement.dataset.motion = next;
    try {
      localStorage.setItem(MOTION_KEY, next);
    } catch {}
  };
  return (
    <button type="button" role="switch" aria-checked={reduce} onClick={flip} className={`motion-toggle ${className}`} title="Reduce motion: animations are replaced by instant changes" data-testid="motion-toggle">
      <span className={compact ? "sr-only" : ""}>Reduce motion</span>
      <span className="switch" aria-hidden />
    </button>
  );
}

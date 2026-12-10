"use client";
// Market pulse chip: "Market Calm / Active / Hot" with the level's colour and icon, opening a small panel with the
// numbers (components/pulse/PulsePanel.tsx, its own lazy chunk). Desktop: in the header on every page. Phones: on the
// landing page and /map only (place="page"). Each place mounts only at its own width, so a tab reads GET /api/pulse
// once every 3 minutes while visible; the answer is CDN-cached. Hidden when the pulse has no level (no data).
import dynamic from "next/dynamic";
import { useEffect, useId, useRef, useState } from "react";
import type { Pulse, PulseLevel } from "@/lib/pulse/model";
import { usePolling } from "@/lib/hooks/usePolling";
import { ChipButton } from "@/components/ui/primitives";
import { Flame, Gauge, Bolt } from "@/components/ui/icons";
import type { RiskLevel } from "@/components/ui/risk";

const PulsePanel = dynamic(() => import("./PulsePanel"), { ssr: false });

/** Header chip from this width up; the page chips below it (Tailwind `md`). */
export const PULSE_HEADER_MIN = "(min-width: 768px)";
const POLL_MS = 180_000;

export const PULSE_LOOK: Record<PulseLevel, { name: string; level?: RiskLevel; Icon: typeof Flame }> = {
  calm: { name: "Calm", Icon: Gauge },
  active: { name: "Active", level: "watch", Icon: Bolt },
  hot: { name: "Hot", level: "danger", Icon: Flame },
};

async function fetchPulse(signal: AbortSignal): Promise<Pulse> {
  const r = await fetch("/api/pulse", { signal });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return (await r.json()) as Pulse;
}

export default function PulseChip({ place, className = "" }: { place: "header" | "page"; className?: string }) {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia?.(PULSE_HEADER_MIN);
    if (!mq) return;
    const set = () => setOn(place === "header" ? mq.matches : !mq.matches);
    set();
    mq.addEventListener?.("change", set);
    return () => mq.removeEventListener?.("change", set);
  }, [place]);
  return on ? <Chip place={place} className={className} /> : null;
}

function Chip({ place, className }: { place: "header" | "page"; className: string }) {
  const p = usePolling("pulse", fetchPulse, POLL_MS);
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLSpanElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      btn.current?.focus();
    };
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [open]);

  const pulse = p.data;
  if (!pulse?.level) return null;
  const look = PULSE_LOOK[pulse.level];
  return (
    <span ref={root} className={`relative inline-flex ${className}`} data-testid={`pulse-${place}`}>
      <ChipButton
        ref={btn}
        type="button"
        level={look.level}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={`Market ${look.name}. ${pulse.reason}`}
        title={pulse.reason}
        onClick={() => setOpen((o) => !o)}
        data-pulse={pulse.level}
      >
        <look.Icon size={13} strokeWidth={2.2} />
        <span>Market</span>
        <span className="font-semibold">{look.name}</span>
      </ChipButton>
      {open && <PulsePanel id={id} pulse={pulse} align={place === "header" ? "right" : "left"} onClose={() => (setOpen(false), btn.current?.focus())} />}
    </span>
  );
}

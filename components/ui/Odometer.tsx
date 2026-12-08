"use client";
// M12 Odometer: a live number whose changed digits roll (per-digit column, transform only). A visually hidden text
// node carries the value for assistive tech; the columns are aria-hidden. With `value`, the whole number tints
// green / red for 900 ms in the direction of the change. Reduced motion: text swap, no tint (app/globals.css).
import { useEffect, useRef } from "react";
import { odoCells, tickDirection } from "@/lib/ui/odometer";
import { isReducedMotion } from "@/lib/ui/motion";

const DIGITS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];

export default function Odometer({ text, value, className = "" }: { text: string; /** Raw number behind `text`: enables the direction tint. */ value?: number | null; className?: string }) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const prev = useRef<number | null | undefined>(value);
  useEffect(() => {
    const dir = tickDirection(prev.current, value);
    prev.current = value;
    const el = ref.current;
    if (!el || !dir || isReducedMotion()) return;
    el.classList.remove("tick-up", "tick-down");
    void el.offsetWidth; // restart the tint
    el.classList.add(dir > 0 ? "tick-up" : "tick-down");
  }, [value]);
  return (
    <span ref={ref} className={className} data-odo={text}>
      <span className="sr-only">{text}</span>
      <span className="odo" aria-hidden>
        {odoCells(text).map((c) =>
          c.digit === null ? (
            <span key={`s${c.key}`}>{c.ch}</span>
          ) : (
            <span key={`d${c.key}`} className="od">
              <span className="odc" style={{ transform: `translateY(-${c.digit * 10}%)` }}>
                {DIGITS.map((d) => (
                  <b key={d}>{d}</b>
                ))}
              </span>
            </span>
          ),
        )}
      </span>
    </span>
  );
}

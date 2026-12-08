// M20 Tick ring: fills until the next live mark is due; restarts on every tick (`tick` changes). Reduced motion:
// a full, static ring. The one deliberate non-transform animation (14 px stroke-dashoffset, SPEC §5).
export default function TickRing({ tick, periodMs = 5000, className = "" }: { tick: number; periodMs?: number; className?: string }) {
  return (
    <svg className={`tick-ring ${className}`} viewBox="0 0 14 14" aria-hidden focusable={false} style={{ ["--ring-ms" as string]: `${periodMs}ms` }}>
      <circle className="bg" cx="7" cy="7" r="5" />
      <circle key={tick} className="fg" cx="7" cy="7" r="5" />
    </svg>
  );
}

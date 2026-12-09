// Krok Labs brand in the app: the header lockup (animated), the mark alone (animated, narrow headers) and the small
// tab-icon geometry for sizes under 24 px. Inline SVG, so the colour tokens and the pause hook reach it; the classes
// (kl-*) and the 10 s loop live in app/globals.css ("Krok Labs brand"). Server components: no client JS.
// Under Reduce motion (in-app switch or system setting) the loop stops at the rest pose; a hidden tab pauses it
// (--kl-play, set by LOGO_PLAY_SCRIPT in lib/ui/motion.ts).
import { MARK_ACCENT, MARK_INK, WORD_KROK, WORD_LABS } from "@/lib/brand/paths";

const Treads = ({ animated }: { animated: boolean }) => (
  <>
    <path className={animated ? "kl-i kl-m kl-t1" : "kl-i"} d={MARK_INK} />
    <path className={animated ? "kl-a kl-m kl-t2" : "kl-a"} d={MARK_ACCENT} />
  </>
);

/** Mark + wordmark, 122 × 32 box. Height comes from the class (28 px in the header, ≥ 20 px anywhere). */
export function BrandLockup({ animated = true, className = "" }: { animated?: boolean; className?: string }) {
  return (
    <svg viewBox="0 0 122 32" className={`kl-logo ${className}`} aria-hidden focusable={false}>
      <g transform="translate(0.5 2) scale(0.4375)">
        <Treads animated={animated} />
      </g>
      <g transform="translate(36 22.55) scale(0.019)">
        <path className="kl-i" transform="translate(-77 0)" d={WORD_KROK} />
        <path className="kl-u" transform="translate(2237 0)" d={WORD_LABS} />
      </g>
    </svg>
  );
}

/** The mark alone, 64 × 64 box; 24 px minimum. */
export function BrandMark({ animated = true, className = "" }: { animated?: boolean; className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={`kl-logo ${className}`} aria-hidden focusable={false}>
      <Treads animated={animated} />
    </svg>
  );
}

/** Below 24 px: the tab-icon geometry redrawn on a 16 px grid (favicon.svg), never a scaled mark. */
export function BrandIcon({ size = 16, className = "" }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className={`kl-logo ${className}`} aria-hidden focusable={false}>
      <g className="kl-i">
        <rect x="0" y="13" width="7" height="3" rx=".8" />
        <rect x="4" y="9" width="3" height="7" rx=".8" />
      </g>
      <g className="kl-a">
        <rect x="8" y="5" width="7" height="3" rx=".8" />
        <rect x="12" y="1" width="3" height="7" rx=".8" />
      </g>
    </svg>
  );
}

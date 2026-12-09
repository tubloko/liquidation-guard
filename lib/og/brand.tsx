// Krok Labs brand block for the link cards (app/opengraph-image.tsx, app/map/[symbol]/opengraph-image.tsx), drawn by
// Satori: explicit dark-theme fills, no CSS variables. Geometry from the OG template og-1200x630.svg of the final brand
// assets: mark 64 px at (72, 64), wordmark beside it, tagline bottom-left with its baseline 72 px above the bottom edge.
import { MARK_ACCENT, MARK_INK, TAGLINE, WORD_KROK, WORD_LABS } from "../brand/paths";

export const OG = {
  ink: "#edf0f5",
  accent: "#8fb0ff",
  muted: "#8b95a7",
  /** Card background: the brand's dark gradient (top #161b23 to bottom #04060a). */
  background: "linear-gradient(180deg, #161b23 0%, #04060a 100%)",
};

/** Mark + wordmark; `height` 64 matches the template. Box 278 × 64. */
export function OgLockup({ height = 64 }: { height?: number }) {
  const k = height / 64;
  return (
    <svg width={Math.round(278 * k)} height={height} viewBox="0 0 278 64">
      <path fill={OG.ink} d={MARK_INK} />
      <path fill={OG.accent} d={MARK_ACCENT} />
      <g transform="translate(82 51.5) scale(0.044)">
        <path fill={OG.ink} transform="translate(-77 0)" d={WORD_KROK} />
        <path fill={OG.muted} transform="translate(2237 0)" d={WORD_LABS} />
      </g>
    </svg>
  );
}

/** "Liquidation risk cockpit for Solana" at the template's 28 px; the box spans cap height to descender. */
export const TAGLINE_BOX = { width: 443, height: 25, ascent: 20.3 };
export function OgTagline() {
  return (
    <svg width={TAGLINE_BOX.width} height={TAGLINE_BOX.height} viewBox="0 -726 15820 893">
      <path fill={OG.muted} transform="translate(-92 0)" d={TAGLINE} />
    </svg>
  );
}

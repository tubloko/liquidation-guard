// Krok Labs brand block for the link cards (app/opengraph-image.tsx, app/map/[symbol]/opengraph-image.tsx), drawn by
// Satori: explicit dark-theme fills, no CSS variables. Geometry from the OG template og-1200x630.svg of the final brand
// assets: mark 64 px at (72, 64), wordmark beside it; bottom-left the tagline (28 px, baseline y 528) and under it the
// smaller chains line (20 px, baseline y 558), both muted.
import { CHAINS, MARK_ACCENT, MARK_INK, TAGLINE, WORD_KROK, WORD_LABS } from "../brand/paths";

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

/** The tagline at 28 px; the box spans the tallest glyph to the descender (font units -726..162). */
export const TAGLINE_BOX = { width: 585, height: 25, ascent: 20.3 };
/** The chains line ("Solana · Hyperliquid", font units 55..9089) at 20 px, same vertical box. */
export const CHAINS_BOX = { width: 181, height: 18, ascent: 14.5 };

/** Tagline over the chains line, as one bottom-left block (52 px from the tagline's top to the chains baseline). */
export function OgTagline() {
  return (
    <div style={{ display: "flex", flexDirection: "column" }}>
      <svg width={TAGLINE_BOX.width} height={TAGLINE_BOX.height} viewBox="0 -726 20896 888">
        <path fill={OG.muted} transform="translate(-92 0)" d={TAGLINE} />
      </svg>
      <svg width={CHAINS_BOX.width} height={CHAINS_BOX.height} viewBox="0 -726 9050 888" style={{ marginTop: 30 - TAGLINE_BOX.height + TAGLINE_BOX.ascent - CHAINS_BOX.ascent }}>
        <path fill={OG.muted} transform="translate(-55 0)" d={CHAINS} />
      </svg>
    </div>
  );
}
/** Top of the block so that the chains baseline sits 72 px above the bottom edge (the template's bottom margin). */
export const TAGLINE_BLOCK_TOP = 630 - 72 - 30 - TAGLINE_BOX.ascent;

// Static Open Graph / Twitter card (1200×630), rendered at build time. Brand block top-left and tagline bottom-left
// with the chains line under it (lib/og/brand.tsx, the brand's OG template); the headline and the bars between them. The bars are a decorative
// motif, not data.
import { ImageResponse } from "next/og";
import { OG, OgLockup, OgTagline, TAGLINE_BLOCK_TOP } from "@/lib/og/brand";

export const alt = "Krok Labs — know your liquidation price before the market does";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const LONGS = [18, 30, 22, 46, 28, 70, 34, 52, 120, 40, 64, 36, 88, 48, 30, 58, 26, 40, 22, 16].map((h) => h * 0.8);
const SHORTS = [14, 24, 40, 20, 66, 30, 44, 22, 96, 34, 26, 50, 18, 30, 14, 22].map((h) => h * 0.8);
const BARS_H = 100;

export default function OgImage() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", position: "relative", backgroundImage: OG.background, color: OG.ink, fontFamily: "sans-serif" }}>
        <div style={{ position: "absolute", left: 72, top: 64, display: "flex" }}>
          <OgLockup />
        </div>
        <div style={{ position: "absolute", right: 72, top: 84, fontSize: 22, color: OG.muted, display: "flex" }}>Jupiter Perps + Phoenix</div>
        <div style={{ position: "absolute", left: 72, right: 72, top: 190, display: "flex", flexDirection: "column" }}>
          <div style={{ fontSize: 70, fontWeight: 700, letterSpacing: -3, lineHeight: 1.04, display: "flex", flexDirection: "column" }}>
            <span>Know your liquidation price</span>
            <span style={{ color: OG.muted }}>before the market does.</span>
          </div>
          <div style={{ display: "flex", alignItems: "flex-end", height: BARS_H, marginTop: 44, borderBottom: "2px solid #2b3442", position: "relative" }}>
            <div style={{ display: "flex", alignItems: "flex-end", gap: 6, flex: LONGS.length }}>
              {LONGS.map((h, i) => (
                <div key={i} style={{ flex: 1, height: h, background: "#10ad9e", opacity: i === 8 ? 1 : 0.6, borderRadius: 3 }} />
              ))}
            </div>
            <div style={{ width: 4, height: BARS_H, background: OG.ink, margin: "0 14px", borderRadius: 2 }} />
            <div style={{ display: "flex", alignItems: "flex-end", gap: 6, flex: SHORTS.length }}>
              {SHORTS.map((h, i) => (
                <div key={i} style={{ flex: 1, height: h, background: "#f2634c", opacity: i === 8 ? 1 : 0.6, borderRadius: 3 }} />
              ))}
            </div>
            <div style={{ position: "absolute", left: 252, top: 0, width: 4, height: BARS_H, background: "#ff5a4f", borderRadius: 2 }} />
            <div style={{ position: "absolute", left: 270, top: 0, background: "#ff5a4f", color: "#07090c", fontSize: 16, fontWeight: 700, padding: "3px 10px", borderRadius: 7, display: "flex" }}>YOUR LIQ</div>
          </div>
        </div>
        <div style={{ position: "absolute", left: 72, top: TAGLINE_BLOCK_TOP, display: "flex" }}>
          <OgTagline />
        </div>
      </div>
    ),
    size,
  );
}

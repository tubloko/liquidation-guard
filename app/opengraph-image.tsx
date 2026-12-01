// Static Open Graph / Twitter card (1200×630), rendered at build time. The bars are a decorative motif, not data.
import { ImageResponse } from "next/og";

export const alt = "Liquidation Guard — know your liquidation price before the market does";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const LONGS = [18, 30, 22, 46, 28, 70, 34, 52, 120, 40, 64, 36, 88, 48, 30, 58, 26, 40, 22, 16];
const SHORTS = [14, 24, 40, 20, 66, 30, 44, 22, 96, 34, 26, 50, 18, 30, 14, 22];

export default function OgImage() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", background: "#07090c", color: "#edf0f5", padding: 64, fontFamily: "sans-serif" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
          <svg width="56" height="56" viewBox="0 0 32 32">
            <rect width="32" height="32" rx="8" fill="#8fb0ff" />
            <path d="M16 5.500 7.500 8.800v6.700c0 5.200 3.500 9.200 8.500 11 5-1.800 8.500-5.800 8.500-11V8.800L16 5.500Z" fill="#06102b" />
            <path d="M9.500 18.500h4l2-5 2.500 7 1.500-2h3" fill="none" stroke="#8fb0ff" strokeWidth="1.900" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <div style={{ fontSize: 30, fontWeight: 600, display: "flex" }}>
            Liquidation<span style={{ color: "#8b95a7", marginLeft: 8 }}>Guard</span>
          </div>
          <div style={{ marginLeft: "auto", fontSize: 20, color: "#8b95a7", display: "flex" }}>Jupiter Perps + Phoenix · Solana</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ fontSize: 74, fontWeight: 700, letterSpacing: -3, lineHeight: 1.04, display: "flex", flexDirection: "column" }}>
            <span>Know your liquidation price</span>
            <span style={{ color: "#8b95a7" }}>before the market does.</span>
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "flex-end", height: 150, borderBottom: "2px solid #2b3442", position: "relative" }}>
          <div style={{ display: "flex", alignItems: "flex-end", gap: 6, flex: LONGS.length }}>
            {LONGS.map((h, i) => (
              <div key={i} style={{ flex: 1, height: h, background: "#10ad9e", opacity: i === 8 ? 1 : 0.6, borderRadius: 3 }} />
            ))}
          </div>
          <div style={{ width: 4, height: 150, background: "#edf0f5", margin: "0 14px", borderRadius: 2 }} />
          <div style={{ display: "flex", alignItems: "flex-end", gap: 6, flex: SHORTS.length }}>
            {SHORTS.map((h, i) => (
              <div key={i} style={{ flex: 1, height: h, background: "#f2634c", opacity: i === 8 ? 1 : 0.6, borderRadius: 3 }} />
            ))}
          </div>
          <div style={{ position: "absolute", left: 252, top: 0, width: 4, height: 150, background: "#ff5a4f", borderRadius: 2 }} />
          <div style={{ position: "absolute", left: 196, top: -34, background: "#ff5a4f", color: "#07090c", fontSize: 18, fontWeight: 700, padding: "4px 12px", borderRadius: 8, display: "flex" }}>YOUR LIQ</div>
        </div>
      </div>
    ),
    size,
  );
}

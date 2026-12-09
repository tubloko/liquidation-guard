// Satori views of the map link cards: the live map (app/map/[symbol]/opengraph-image.tsx), a stored hour
// (…/at/[at]/opengraph-image.tsx) and a cascade replay (…/replay/[from]/[to]/opengraph-image.tsx). Explicit dark-theme
// fills (Satori has no CSS variables). Models: lib/og/mapCard.ts, lib/og/historyCard.ts.
import type { ReactElement } from "react";
import { ImageResponse } from "next/og";
import type { CardBar, CardModel } from "./mapCard";
import type { ReplayCard } from "./historyCard";
import { OG, OgLockup, OgTagline } from "./brand";

export const CARD_SIZE = { width: 1200, height: 630 };
export const CARD_TYPE = "image/png";
const C = { text: "#edf0f5", muted: "#8b95a7", faint: "#5a6373", line: "#2b3442", long: "#10ad9e", short: "#f2634c", down: "#9a8cff", up: "#e46fc4", gone: "#3a4352" };

function Header({ title }: { title: string }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
      <OgLockup height={44} />
      <div style={{ marginLeft: "auto", fontSize: 22, color: C.muted, display: "flex" }}>{title}</div>
    </div>
  );
}

const H = 170;
/** The histogram strip: perps bars (faded when a replay passed them), lending shaded behind, vertical markers. */
function Bars({ bars, marks }: { bars: (CardBar & { goneLong?: boolean; goneShort?: boolean })[]; marks: { at: number; color: string; dashed?: boolean }[] }) {
  return (
    <div style={{ display: "flex", position: "relative", height: H, marginTop: "auto", borderBottom: `2px solid ${C.line}` }}>
      {bars.map((b, i) => (
        <div key={i} style={{ display: "flex", flex: 1, position: "relative", height: H, margin: "0 1px" }}>
          {b.down > 0 && <div style={{ position: "absolute", bottom: 0, left: 0, right: 0, height: Math.max(2, b.down * H), background: C.down, opacity: 0.35, display: "flex" }} />}
          {b.up > 0 && <div style={{ position: "absolute", bottom: 0, left: 0, right: 0, height: Math.max(2, b.up * H), background: C.up, opacity: 0.35, display: "flex" }} />}
          {b.long > 0 && <div style={{ position: "absolute", bottom: 0, left: "18%", right: "18%", height: Math.max(2, b.long * H), background: b.goneLong ? C.gone : C.long, borderRadius: 3, display: "flex" }} />}
          {b.short > 0 && <div style={{ position: "absolute", bottom: 0, left: "18%", right: "18%", height: Math.max(2, b.short * H), background: b.goneShort ? C.gone : C.short, borderRadius: 3, display: "flex" }} />}
        </div>
      ))}
      {marks.map((m, i) => (
        <div key={i} style={{ position: "absolute", left: `${m.at * 100}%`, top: -8, width: 3, height: H + 8, background: m.color, opacity: m.dashed ? 0.6 : 1, display: "flex" }} />
      ))}
    </div>
  );
}

const label = { fontSize: 20, color: C.muted, display: "flex" } as const;
const big = { fontSize: 56, fontWeight: 700, letterSpacing: -2, display: "flex" } as const;

/** The live (or one stored hour's) map card. */
export function MapCardView({ m, title }: { m: CardModel; title?: string }) {
  return (
    <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", backgroundImage: OG.background, color: C.text, padding: "44px 56px", fontFamily: "sans-serif" }}>
      <Header title={title ?? `${m.symbol} liquidation map`} />
      <div style={{ display: "flex", alignItems: "flex-end", gap: 40, marginTop: 30 }}>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={label}>Mark</div>
          <div style={big}>{m.mark}</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={label}>Perps open interest</div>
          <div style={big}>{m.oi}</div>
          <div style={{ fontSize: 18, color: C.faint, display: "flex" }}>{m.oiSplit}</div>
        </div>
        {m.moves.map((x) => (
          <div key={x.pct} style={{ display: "flex", flexDirection: "column", marginLeft: x.pct === 0.05 ? "auto" : 0 }}>
            <div style={label}>{`Liquidated by a ${x.pct * 100}% move`}</div>
            <div style={{ fontSize: 30, fontWeight: 700, display: "flex", gap: 14 }}>
              <span style={{ color: C.long, display: "flex" }}>{`↓ ${x.longs}`}</span>
              <span style={{ color: C.short, display: "flex" }}>{`↑ ${x.shorts}`}</span>
            </div>
            {x.down !== undefined && (
              <div style={{ fontSize: 20, display: "flex", gap: 12, color: C.muted }}>
                <span style={{ display: "flex" }}>lending</span>
                <span style={{ color: C.down, display: "flex" }}>{`↓ ${x.down}`}</span>
                <span style={{ color: C.up, display: "flex" }}>{`↑ ${x.up}`}</span>
              </div>
            )}
          </div>
        ))}
      </div>
      <Bars bars={m.bars} marks={[{ at: m.markAt, color: C.text }]} />
      <div style={{ display: "flex", justifyContent: "space-between", marginTop: 12, fontSize: 17, color: C.faint }}>
        <span style={{ display: "flex" }}>{`−25%   ${m.hasLending ? "perps bars · lending shaded" : "longs left · shorts right"}`}</span>
        <span style={{ display: "flex" }}>{m.footer}</span>
        <span style={{ display: "flex" }}>+25%</span>
      </div>
    </div>
  );
}

/** A cascade replay: the move, what the start map had in the way, the open-interest change; passed bars greyed. */
export function ReplayCardView({ m }: { m: ReplayCard }) {
  const w = Math.round(m.windowPct * 100);
  return (
    <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", backgroundImage: OG.background, color: C.text, padding: "44px 56px", fontFamily: "sans-serif" }}>
      <Header title={m.range} />
      <div style={{ display: "flex", flexDirection: "column", marginTop: 26 }}>
        <div style={{ ...label, gap: 24 }}>
          <span style={{ display: "flex" }}>{m.price}</span>
          {m.oi && <span style={{ display: "flex", color: C.text }}>{`Long open interest ${m.oi}`}</span>}
        </div>
        <div style={{ display: "flex", alignItems: "flex-end", gap: 48 }}>
          <div style={{ ...big, color: m.summary.pct < 0 ? C.short : C.long, flexShrink: 0, whiteSpace: "nowrap" }}>{m.title}</div>
          <div style={{ display: "flex", flexDirection: "column" }}>
            <div style={label}>{`Longs liquidated · ${m.longsN}`}</div>
            <div style={{ fontSize: 44, fontWeight: 700, letterSpacing: -1, color: C.long, display: "flex" }}>{`↓ ${m.longs}`}</div>
          </div>
          <div style={{ display: "flex", flexDirection: "column" }}>
            <div style={label}>Shorts</div>
            <div style={{ fontSize: 44, fontWeight: 700, letterSpacing: -1, color: C.short, display: "flex" }}>{`↑ ${m.shorts}`}</div>
          </div>
        </div>
      </div>
      <Bars
        bars={m.bars}
        marks={[
          { at: 0.5, color: C.text, dashed: true },
          { at: m.endAt, color: C.text },
        ]}
      />
      <div style={{ display: "flex", justifyContent: "space-between", marginTop: 12, fontSize: 17, color: C.faint }}>
        <span style={{ display: "flex" }}>{`−${w}%   grey = liquidated on the way`}</span>
        <span style={{ display: "flex" }}>{m.footer}</span>
        <span style={{ display: "flex" }}>{`+${w}%`}</span>
      </div>
    </div>
  );
}

export function FallbackCardView({ title = "Solana liquidation map", note = "Snapshot unavailable right now." }: { title?: string; note?: string }) {
  return (
    <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", backgroundImage: OG.background, color: C.text, padding: 72, fontFamily: "sans-serif" }}>
      <Header title={title} />
      <div style={{ fontSize: 64, fontWeight: 700, letterSpacing: -2, display: "flex" }}>Where real on-chain positions get liquidated.</div>
      <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between" }}>
        <OgTagline />
        <div style={{ fontSize: 22, color: C.muted, display: "flex" }}>{note}</div>
      </div>
    </div>
  );
}

/** Renders to bytes here (not lazily in the response stream), so a render error can be caught and become the fallback. */
export const renderCard = (el: ReactElement) => new ImageResponse(el, CARD_SIZE).arrayBuffer();
export const pngResponse = (body: ArrayBuffer, cacheControl: string) =>
  new Response(body.slice(0), { headers: { "content-type": CARD_TYPE, "cache-control": cacheControl } });

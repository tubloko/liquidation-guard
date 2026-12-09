// Dynamic link card for /map/[symbol] (x.com, Telegram, Slack): the current ladder from the latest snapshot — open
// interest, what a 5% / 10% move liquidates (perps, plus lending debt on SOL) and a small histogram. Only our own
// on-chain aggregates and the snapshot's mark (attributed to Jupiter). Rendered on request; the CDN keeps it 10 min,
// browsers 5 min, and a stale copy may be served for up to an hour while a fresh one renders. Each server instance
// also keeps the rendered PNG per market for 5 min (lib/og/cardCache.ts), so query strings do not cause renders.
// Anything unexpected (no snapshot, an undated or expired one, a render error) gives the generic card.
import type { ReactElement } from "react";
import { ImageResponse } from "next/og";
import { CARD_CACHE_CONTROL, FALLBACK_CACHE_CONTROL, cardModel, type CardModel } from "@/lib/og/mapCard";
import { getCard, putCard } from "@/lib/og/cardCache";
import { loadLendingMap, loadMarketMap } from "@/lib/og/snapshot";
import { OG, OgLockup, OgTagline } from "@/lib/og/brand";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const alt = "Liquidation map: real on-chain positions and lending debt by liquidation price, against the mark";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const SYMBOLS = ["SOL", "BTC", "ETH"];
const C = { text: "#edf0f5", muted: "#8b95a7", faint: "#5a6373", line: "#2b3442", long: "#10ad9e", short: "#f2634c", down: "#9a8cff", up: "#e46fc4" };

function Header({ title }: { title: string }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
      <OgLockup height={44} />
      <div style={{ marginLeft: "auto", fontSize: 22, color: C.muted, display: "flex" }}>{title}</div>
    </div>
  );
}

function Card({ m }: { m: CardModel }) {
  const H = 170;
  return (
    <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", backgroundImage: OG.background, color: C.text, padding: "44px 56px", fontFamily: "sans-serif" }}>
      <Header title={`${m.symbol} liquidation map`} />
      <div style={{ display: "flex", alignItems: "flex-end", gap: 40, marginTop: 30 }}>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ fontSize: 20, color: C.muted, display: "flex" }}>Mark</div>
          <div style={{ fontSize: 56, fontWeight: 700, letterSpacing: -2, display: "flex" }}>{m.mark}</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ fontSize: 20, color: C.muted, display: "flex" }}>Perps open interest</div>
          <div style={{ fontSize: 56, fontWeight: 700, letterSpacing: -2, display: "flex" }}>{m.oi}</div>
          <div style={{ fontSize: 18, color: C.faint, display: "flex" }}>{m.oiSplit}</div>
        </div>
        {m.moves.map((x) => (
          <div key={x.pct} style={{ display: "flex", flexDirection: "column", marginLeft: x.pct === 0.05 ? "auto" : 0 }}>
            <div style={{ fontSize: 20, color: C.muted, display: "flex" }}>{`Liquidated by a ${x.pct * 100}% move`}</div>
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
      <div style={{ display: "flex", position: "relative", height: H, marginTop: "auto", borderBottom: `2px solid ${C.line}` }}>
        {m.bars.map((b, i) => (
          <div key={i} style={{ display: "flex", flex: 1, position: "relative", height: H, margin: "0 1px" }}>
            {b.down > 0 && <div style={{ position: "absolute", bottom: 0, left: 0, right: 0, height: Math.max(2, b.down * H), background: C.down, opacity: 0.35, display: "flex" }} />}
            {b.up > 0 && <div style={{ position: "absolute", bottom: 0, left: 0, right: 0, height: Math.max(2, b.up * H), background: C.up, opacity: 0.35, display: "flex" }} />}
            {b.long > 0 && <div style={{ position: "absolute", bottom: 0, left: "18%", right: "18%", height: Math.max(2, b.long * H), background: C.long, borderRadius: 3, display: "flex" }} />}
            {b.short > 0 && <div style={{ position: "absolute", bottom: 0, left: "18%", right: "18%", height: Math.max(2, b.short * H), background: C.short, borderRadius: 3, display: "flex" }} />}
          </div>
        ))}
        <div style={{ position: "absolute", left: `${m.markAt * 100}%`, top: -8, width: 3, height: H + 8, background: C.text, display: "flex" }} />
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", marginTop: 12, fontSize: 17, color: C.faint }}>
        <span style={{ display: "flex" }}>{`−25%   ${m.hasLending ? "perps bars · lending shaded" : "longs left · shorts right"}`}</span>
        <span style={{ display: "flex" }}>{m.footer}</span>
        <span style={{ display: "flex" }}>+25%</span>
      </div>
    </div>
  );
}

function Fallback() {
  return (
    <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", backgroundImage: OG.background, color: C.text, padding: 72, fontFamily: "sans-serif" }}>
      <Header title="Solana liquidation map" />
      <div style={{ fontSize: 64, fontWeight: 700, letterSpacing: -2, display: "flex" }}>Where real on-chain positions get liquidated.</div>
      <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between" }}>
        <OgTagline />
        <div style={{ fontSize: 22, color: C.muted, display: "flex" }}>Snapshot unavailable right now.</div>
      </div>
    </div>
  );
}

/** Renders to bytes here (not lazily in the response stream), so a render error is caught and becomes the fallback. */
const render = (el: ReactElement) => new ImageResponse(el, size).arrayBuffer();
const png = (body: ArrayBuffer, fallback: boolean) =>
  new Response(body.slice(0), { headers: { "content-type": contentType, "cache-control": fallback ? FALLBACK_CACHE_CONTROL : CARD_CACHE_CONTROL } });

async function cardFor(s: string, now: number): Promise<ArrayBuffer | null> {
  try {
    const [map, lending] = await Promise.all([loadMarketMap(s).catch(() => null), loadLendingMap(s, now).catch(() => null)]);
    if (!map) return null;
    const m = cardModel(map, lending, now);
    return m.stale ? null : await render(<Card m={m} />);
  } catch {
    return null;
  }
}

export default async function Image({ params }: { params: Promise<{ symbol: string }> }) {
  const { symbol } = await params;
  const s = String(symbol).toUpperCase();
  const key = SYMBOLS.includes(s) ? s : "?";
  const now = Date.now();
  const hit = getCard(key, now);
  if (hit) return png(hit.png, hit.fallback);
  const card = key === "?" ? null : await cardFor(s, now);
  const body = card ?? (await render(<Fallback />));
  putCard(key, { at: now, png: body, fallback: !card });
  return png(body, !card);
}

// Dynamic link card for /map/[symbol] (x.com, Telegram, Slack): the current ladder from the latest snapshot — open
// interest, what a 5% / 10% move liquidates (perps, plus lending debt on SOL) and a small histogram. Only our own
// on-chain aggregates and the snapshot's mark (attributed to Jupiter). Rendered on request; the CDN keeps it 10 min,
// browsers 5 min, and a stale copy may be served for up to an hour while a fresh one renders. Each server instance
// also keeps the rendered PNG per market for 5 min (lib/og/cardCache.ts), so query strings do not cause renders.
// Anything unexpected (no snapshot, an undated or expired one, a render error) gives the generic card.
import { CARD_CACHE_CONTROL, FALLBACK_CACHE_CONTROL, cardModel } from "@/lib/og/mapCard";
import { getCard, putCard } from "@/lib/og/cardCache";
import { loadLendingMap, loadMarketMap } from "@/lib/og/snapshot";
import { FallbackCardView, MapCardView, pngResponse, renderCard as render } from "@/lib/og/mapCardView";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const alt = "Liquidation map: real on-chain positions and lending debt by liquidation price, against the mark";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const SYMBOLS = ["SOL", "BTC", "ETH"];
const png = (body: ArrayBuffer, fallback: boolean) => pngResponse(body, fallback ? FALLBACK_CACHE_CONTROL : CARD_CACHE_CONTROL);

async function cardFor(s: string, now: number): Promise<ArrayBuffer | null> {
  try {
    const [map, lending] = await Promise.all([loadMarketMap(s).catch(() => null), loadLendingMap(s, now).catch(() => null)]);
    if (!map) return null;
    const m = cardModel(map, lending, now);
    return m.stale ? null : await render(<MapCardView m={m} />);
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
  const body = card ?? (await render(<FallbackCardView />));
  putCard(key, { at: now, png: body, fallback: !card });
  return png(body, !card);
}

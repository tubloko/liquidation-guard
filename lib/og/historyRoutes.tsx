// The two map-history link-card routes (app/map/[symbol]/at/[at], app/map/[symbol]/replay/[from]/[to]): validate the
// path, load the history files, render once per key per instance (lib/og/cardCache.ts historyCards), and cache a card
// of a time that is over for a day at the CDN. Anything missing (no stored map for that hour, no rows, a render error)
// gives the generic card with a short cache, so a later backfill shows up.
import { historyReader, loadMapAt, loadReplay, type HistoryReader } from "../data/fetchHistory";
import { fmtWhen, parseAtView, parseReplayView } from "../data/historyUrl";
import { CARD_CACHE_CONTROL, FALLBACK_CACHE_CONTROL } from "./mapCard";
import { historyCards } from "./cardCache";
import { PAST_CARD_CACHE_CONTROL, SETTLED_MS, atCardModel, replayCardModel } from "./historyCard";
import { FallbackCardView, MapCardView, ReplayCardView, pngResponse, renderCard } from "./mapCardView";

const SYMBOLS = ["SOL", "BTC", "ETH"];

async function serve(key: string | null, endsAt: number, make: () => Promise<ArrayBuffer | null>, title: string): Promise<Response> {
  const now = Date.now();
  const hit = key ? historyCards.get(key, now) : null;
  const cc = (fallback: boolean) => (fallback ? FALLBACK_CACHE_CONTROL : endsAt < now - SETTLED_MS ? PAST_CARD_CACHE_CONTROL : CARD_CACHE_CONTROL);
  if (hit) return pngResponse(hit.png, cc(hit.fallback));
  const card = key ? await make().catch(() => null) : null;
  const body = card ?? (await renderCard(<FallbackCardView title={title} note="No stored map for this time." />));
  if (key) historyCards.put(key, { at: now, png: body, fallback: !card });
  return pngResponse(body, cc(!card));
}

export async function atCardResponse(symbol: string, at: string, reader: HistoryReader = historyReader(fetch, 4000)): Promise<Response> {
  const s = String(symbol).toUpperCase();
  const v = SYMBOLS.includes(s) ? parseAtView(at, Date.now()) : null;
  if (!v || v.kind !== "at") return serve(null, 0, async () => null, "Liquidation map history");
  return serve(
    `${s}@${fmtWhen(v.at)}`,
    v.at,
    async () => {
      const map = await loadMapAt(reader, s, v.at);
      const m = map ? atCardModel(map) : null;
      return m ? renderCard(<MapCardView m={m} title={m.title} />) : null;
    },
    `${s} liquidation map`,
  );
}

export async function replayCardResponse(symbol: string, from: string, to: string, reader: HistoryReader = historyReader(fetch, 4000)): Promise<Response> {
  const s = String(symbol).toUpperCase();
  const v = SYMBOLS.includes(s) ? parseReplayView(from, to, Date.now()) : null;
  if (!v || v.kind !== "replay") return serve(null, 0, async () => null, "Liquidation map history");
  return serve(
    `${s}@${fmtWhen(v.from)}~${fmtWhen(v.to)}`,
    v.to,
    async () => {
      const r = await loadReplay(reader, s, v.from, v.to);
      const m = r ? replayCardModel(r.map, r.rows, v.to) : null;
      return m ? renderCard(<ReplayCardView m={m} />) : null;
    },
    `${s} liquidation map`,
  );
}

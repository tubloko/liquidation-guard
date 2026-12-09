// Rendered link cards, kept per key in this server instance for a few minutes. The live map card's key is the market
// symbol only: the request's query string (Next appends a build hash to the og:image URL, and anyone can append more)
// never triggers another render. Map-history cards (shared /map/<M>/at|replay URLs) have their own, larger store keyed
// by market and time, so they never push the live cards out. The CDN cache (Cache-Control in ./mapCard.ts and
// ./historyCard.ts) stays the first line; this caps the work of the requests that reach the function.
export interface CachedCard { at: number; png: ArrayBuffer; fallback: boolean }

export const CARD_MEMO_MS = 5 * 60_000;
export const FALLBACK_MEMO_MS = 60_000;

export function cardStore(maxEntries: number) {
  const cache = new Map<string, CachedCard>();
  return {
    get(key: string, nowMs: number): CachedCard | null {
      const c = cache.get(key);
      if (!c) return null;
      if (nowMs - c.at >= (c.fallback ? FALLBACK_MEMO_MS : CARD_MEMO_MS) || nowMs < c.at) {
        cache.delete(key);
        return null;
      }
      return c;
    },
    put(key: string, card: CachedCard): void {
      if (!cache.has(key) && cache.size >= maxEntries) cache.delete(cache.keys().next().value!);
      cache.set(key, card);
    },
    clear(): void {
      cache.clear();
    },
  };
}

const live = cardStore(8);
/** Map-history cards (lib/og/historyCard.ts). */
export const historyCards = cardStore(32);

export const getCard = live.get;
export const putCard = live.put;

/** Tests only. */
export function clearCardCache(): void {
  live.clear();
  historyCards.clear();
}

// Rendered link cards, kept per market in this server instance for a few minutes. The key is the market symbol only:
// the request's query string (Next appends a build hash to the og:image URL, and anyone can append more) never
// triggers another render. The CDN cache (Cache-Control in ./mapCard.ts) stays the first line; this caps the work
// of the requests that reach the function.
export interface CachedCard { at: number; png: ArrayBuffer; fallback: boolean }

export const CARD_MEMO_MS = 5 * 60_000;
export const FALLBACK_MEMO_MS = 60_000;
const MAX_ENTRIES = 8;
const cache = new Map<string, CachedCard>();

export function getCard(key: string, nowMs: number): CachedCard | null {
  const c = cache.get(key);
  if (!c) return null;
  if (nowMs - c.at >= (c.fallback ? FALLBACK_MEMO_MS : CARD_MEMO_MS) || nowMs < c.at) {
    cache.delete(key);
    return null;
  }
  return c;
}

export function putCard(key: string, card: CachedCard): void {
  if (!cache.has(key) && cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value!);
  cache.set(key, card);
}

/** Tests only. */
export function clearCardCache(): void {
  cache.clear();
}

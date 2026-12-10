// Pure pieces of the Hyperliquid action round trip (docs: hyperliquid-actions "Reads and sending"): the account mode,
// the asset and dex indexes an action needs from Info answers, and what Hyperliquid's /exchange answer means. No I/O:
// the caller reads Info and POSTs /exchange itself.

/** Account modes (Info: userAbstraction). Unified and portfolio-margin accounts back perps with spot balances. */
export type AccountMode = "standard" | "unified" | "portfolio" | "other";
export const modeOf = (raw: unknown): AccountMode =>
  raw === "unifiedAccount" ? "unified" : raw === "portfolioMargin" ? "portfolio" : raw === "disabled" || raw === "default" ? "standard" : "other";

const num = (x: unknown): number | null => {
  const n = typeof x === "string" ? Number(x) : typeof x === "number" ? x : NaN;
  return Number.isFinite(n) ? n : null;
};

/** Universe index and szDecimals of `coin` in a metaAndAssetCtxs answer. */
export function assetOf(raw: unknown, coin: string): { index: number; szDecimals: number } {
  const u = Array.isArray(raw) && raw[0] && typeof raw[0] === "object" ? (raw[0] as { universe?: unknown }).universe : null;
  if (!Array.isArray(u)) throw new Error("Hyperliquid: bad metaAndAssetCtxs");
  const index = u.findIndex((x) => x && typeof x === "object" && (x as { name?: unknown }).name === coin);
  if (index < 0) throw new Error(`Hyperliquid: market ${coin} not listed`);
  const sz = (u[index] as { szDecimals?: unknown }).szDecimals;
  if (typeof sz !== "number" || !Number.isInteger(sz) || sz < 0 || sz > 10) throw new Error("Hyperliquid: bad szDecimals");
  return { index, szDecimals: sz };
}

/** perpDexs position of a HIP-3 dex (the first entry, null, is the main dex = 0). */
export function dexIndexOf(raw: unknown, dex: string): number {
  if (!dex) return 0;
  if (!Array.isArray(raw)) throw new Error("Hyperliquid: bad perpDexs");
  const i = raw.findIndex((d) => d && typeof d === "object" && (d as { name?: unknown }).name === dex);
  if (i <= 0) throw new Error(`Hyperliquid: perp dex ${dex} not listed`);
  return i;
}

export type SendOutcome =
  | { k: "filled"; size: number; avgPx: number }
  /** IOC found nothing inside the bound: nothing traded. */
  | { k: "not-filled"; reason: string }
  | { k: "accepted" }
  | { k: "refused"; reason: string }
  /** No answer: the action may or may not have been applied. */
  | { k: "unknown"; reason: string };

/** Hyperliquid's answer to /exchange → what happened. */
export function parseExchange(status: number, raw: unknown): SendOutcome {
  if (status === 429) return { k: "refused", reason: "rate limit (HTTP 429)" };
  if (status >= 500) return { k: "unknown", reason: `HTTP ${status}` };
  if (status !== 200) return { k: "refused", reason: `HTTP ${status}` };
  const r = raw && typeof raw === "object" ? (raw as { status?: unknown; response?: unknown }) : null;
  if (!r) return { k: "unknown", reason: "unreadable answer" };
  if (r.status === "err") return { k: "refused", reason: String(r.response ?? "refused").slice(0, 300) };
  if (r.status !== "ok") return { k: "unknown", reason: "unreadable answer" };
  const resp = r.response as { type?: string; data?: { statuses?: unknown[] } } | undefined;
  if (resp?.type === "order") {
    const s = resp.data?.statuses?.[0] as Record<string, any> | undefined;
    if (s?.filled) {
      const size = num(s.filled.totalSz), avgPx = num(s.filled.avgPx);
      return size !== null && avgPx !== null ? { k: "filled", size, avgPx } : { k: "unknown", reason: "unreadable fill" };
    }
    if (typeof s?.error === "string") return /could not immediately match|no liquidity|IOC/i.test(s.error) ? { k: "not-filled", reason: s.error } : { k: "refused", reason: s.error.slice(0, 300) };
    if (s?.resting) return { k: "unknown", reason: "the order is resting on the book" };
    return { k: "unknown", reason: "unreadable order status" };
  }
  return { k: "accepted" };
}

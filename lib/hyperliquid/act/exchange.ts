// Reads an action needs and the one write (docs/hyperliquid-actions.md "Reads and sending"). Browser → Hyperliquid
// directly (api.hyperliquid.xyz is in the CSP connect-src); nothing passes through our server.
//   fresh read   clearinghouseState (position, withdrawable) · metaAndAssetCtxs (asset index, szDecimals, mark, tiers)
//                · perpDexs (HIP-3 only: the dex's index) · userFees (taker rate) · userAbstraction (account mode)
//                · spotClearinghouseState (free spot USDC). ≈ 64–84 weight, once per sheet open or re-check.
//   send         POST /exchange with the body verifySigned returned, byte for byte.
//   track        re-read clearinghouseState until the position changed (size or margin), or give up after ~10 s.
import { httpHlIo, parseClearinghouse, parseMeta, WeightLimiter, type HlIo, type HlPosition, type MarginTier } from "../api";
import { maintenanceMargin } from "../rows";
import type { HlPos } from "./math";

export const HL_EXCHANGE_URL = "https://api.hyperliquid.xyz/exchange";

/** Account modes (Info: userAbstraction). Unified and portfolio-margin accounts back perps with spot balances. */
export type AccountMode = "standard" | "unified" | "portfolio" | "other";
export const modeOf = (raw: unknown): AccountMode =>
  raw === "unifiedAccount" ? "unified" : raw === "portfolioMargin" ? "portfolio" : raw === "disabled" || raw === "default" ? "standard" : "other";

export interface HlFresh {
  owner: string;
  coin: string;
  dex: string;
  asset: number;
  szDecimals: number;
  position: HlPosition;
  pos: HlPos;
  tiers: MarginTier[];
  /** USDC the perps account can move now (clearinghouseState.withdrawable of this dex). */
  withdrawable: number;
  mode: AccountMode;
  /** Free spot USDC (total − hold; unified accounts: available after maintenance); null when not read. */
  spotUsdc: number | null;
  /** The user's taker fee rate (userFees.userCrossRate); null when not read. */
  takerFee: number | null;
  readAt: number;
}

let io: HlIo | null = null;
/** Its own limiter (the cockpit loader keeps 600/min): 200 weight/min is ~3 sheet reads a minute. */
const sheetIo = (): HlIo => (io ??= httpHlIo({ limiter: new WeightLimiter(200) }));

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

/** Hyperliquid's numbers for one position, as the preview math takes them. */
export function hlPos(p: HlPosition, tiers: MarginTier[]): HlPos {
  const size = Math.abs(p.szi);
  const mark = p.positionValue / size;
  const liq = p.liquidationPx !== null && p.liquidationPx > 0 ? p.liquidationPx : null;
  const l = maintenanceMargin((liq ?? mark) * size, tiers).rate;
  return { side: p.szi > 0 ? "long" : "short", size, mark, liq, l: Number.isFinite(l) ? l : 1 / (2 * p.maxLeverage), margin: p.marginMode };
}

export async function readFresh(owner: string, coin: string, signal?: AbortSignal, hl: HlIo = sheetIo()): Promise<HlFresh> {
  const dex = coin.includes(":") ? coin.slice(0, coin.indexOf(":")) : "";
  const d = dex ? { dex } : {};
  const [state, meta, dexes, fees, mode, spot] = await Promise.all([
    hl.info({ type: "clearinghouseState", user: owner, ...d }, signal),
    hl.info({ type: "metaAndAssetCtxs", ...d }, signal),
    dex ? hl.info({ type: "perpDexs" }, signal) : Promise.resolve(null),
    hl.info({ type: "userFees", user: owner }, signal).catch(() => null),
    hl.info({ type: "userAbstraction", user: owner }, signal).catch(() => null),
    hl.info({ type: "spotClearinghouseState", user: owner }, signal).catch(() => null),
  ]);
  const position = parseClearinghouse(state, dex).positions.find((p) => p.coin === coin);
  if (!position) throw new Error("This position is no longer open");
  const { index, szDecimals } = assetOf(meta, coin);
  const asset = dex ? 100_000 + dexIndexOf(dexes, dex) * 10_000 + index : index;
  const tiers = parseMeta(meta, dex).assets[coin]?.tiers ?? [{ lowerBound: 0, maxLeverage: position.maxLeverage }];
  const usdc = spot && typeof spot === "object" && Array.isArray((spot as { balances?: unknown }).balances)
    ? ((spot as { balances: { coin?: string; total?: string; hold?: string }[] }).balances.find((b) => b.coin === "USDC") ?? { total: "0", hold: "0" })
    : null;
  // Unified / portfolio-margin accounts: what USDC can still move after maintenance (tokenToAvailableAfterMaintenance,
  // token 0 = USDC) — their isolated margin comes from there, and their perps `withdrawable` reads 0.
  const after = spot && typeof spot === "object" && Array.isArray((spot as { tokenToAvailableAfterMaintenance?: unknown }).tokenToAvailableAfterMaintenance)
    ? ((spot as { tokenToAvailableAfterMaintenance: unknown[] }).tokenToAvailableAfterMaintenance.find((x) => Array.isArray(x) && x[0] === 0) as [number, string] | undefined)
    : undefined;
  const free = after ? num(after[1]) : usdc ? (num(usdc.total) ?? 0) - (num(usdc.hold) ?? 0) : null;
  return {
    owner,
    coin,
    dex,
    asset,
    szDecimals,
    position,
    pos: hlPos(position, tiers),
    tiers,
    withdrawable: Math.max(0, num((state as { withdrawable?: unknown }).withdrawable) ?? 0),
    mode: modeOf(mode),
    spotUsdc: free === null ? null : Math.max(0, free),
    takerFee: fees && typeof fees === "object" ? num((fees as { userCrossRate?: unknown }).userCrossRate) : null,
    readAt: Date.now(),
  };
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

/** POSTs the verified body. Never retried: a second send could apply twice. */
export async function sendAction(body: string, signal?: AbortSignal, f: typeof fetch = (...a) => fetch(...a)): Promise<SendOutcome> {
  let res: Response;
  try {
    res = await f(HL_EXCHANGE_URL, { method: "POST", headers: { "content-type": "application/json" }, body, signal, cache: "no-store" });
  } catch (e) {
    return { k: "unknown", reason: e instanceof Error ? e.message.slice(0, 120) : "no answer" };
  }
  let raw: unknown = null;
  try {
    raw = await res.json();
  } catch {}
  return parseExchange(res.status, raw);
}

/** Position after the action: re-read until size or margin moved (or 5 tries ≈ 10 s). */
export async function track(owner: string, coin: string, before: HlPosition, signal?: AbortSignal, hl: HlIo = sheetIo(), sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))): Promise<HlPosition | null | "unchanged"> {
  const dex = coin.includes(":") ? coin.slice(0, coin.indexOf(":")) : "";
  for (let i = 0; i < 5; i++) {
    await sleep(2000);
    if (signal?.aborted) return "unchanged";
    try {
      const st = parseClearinghouse(await hl.info({ type: "clearinghouseState", user: owner, ...(dex ? { dex } : {}) }, signal), dex);
      const p = st.positions.find((x) => x.coin === coin) ?? null;
      if (!p || p.szi !== before.szi || Math.abs(p.marginUsed - before.marginUsed) > 1e-6 || p.liquidationPx !== before.liquidationPx) return p;
    } catch {}
  }
  return "unchanged";
}

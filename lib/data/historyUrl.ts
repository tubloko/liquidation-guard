// Shareable map-history URLs. Path segments, not a query string, so the pages stay cacheable and each one has its own
// link card (an opengraph-image route sees only path params):
//   /map/SOL                                       live
//   /map/SOL/at/2026-12-04T14                      the stored map of that UTC hour
//   /map/SOL/replay/2026-12-04T22/2026-12-04T2350  cascade replay from the map at the first time to the second
// A time is UTC, "YYYY-MM-DDTHH" or "YYYY-MM-DDTHHMM". Pure; tested.
import { HISTORY_START } from "./history";

export type HistoryView = { kind: "live" } | { kind: "at"; at: number } | { kind: "replay"; from: number; to: number };

/** Longest replay a URL may ask for (the reader loads one row file per day). */
export const MAX_REPLAY_MS = 7 * 86_400_000;
/** Times this far past "now" are refused (clock skew allowance). */
const FUTURE_MS = 15 * 60_000;
const START_MS = Date.parse(`${HISTORY_START}T00:00:00Z`);
const TOKEN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})(\d{2})?$/;

/** URL token -> epoch ms (UTC), or null when malformed or not a real date/time. */
export function parseWhen(token: unknown): number | null {
  if (typeof token !== "string") return null;
  const m = TOKEN.exec(decodeURIComponent(token));
  if (!m) return null;
  const [, y, mo, d, h, mi = "00"] = m;
  if (+h > 23 || +mi > 59) return null;
  const ms = Date.UTC(+y, +mo - 1, +d, +h, +mi);
  // Date.UTC rolls over (Feb 30 -> Mar 2): refuse anything that does not read back the same
  return new Date(ms).toISOString().slice(0, 16) === `${y}-${mo}-${d}T${h}:${mi}` ? ms : null;
}

/** Epoch ms -> URL token (minutes dropped on the hour; seconds always dropped). */
export function fmtWhen(ms: number): string {
  const iso = new Date(ms).toISOString();
  const mi = iso.slice(14, 16);
  return `${iso.slice(0, 10)}T${iso.slice(11, 13)}${mi === "00" ? "" : mi}`;
}

const inRange = (ms: number, nowMs: number) => ms >= START_MS && ms <= nowMs + FUTURE_MS;

export function parseAtView(at: unknown, nowMs: number): HistoryView | null {
  const t = parseWhen(at);
  return t !== null && inRange(t, nowMs) ? { kind: "at", at: t } : null;
}

export function parseReplayView(from: unknown, to: unknown, nowMs: number): HistoryView | null {
  const a = parseWhen(from), b = parseWhen(to);
  if (a === null || b === null || !inRange(a, nowMs) || !inRange(b, nowMs) || b <= a || b - a > MAX_REPLAY_MS) return null;
  return { kind: "replay", from: a, to: b };
}

export function historyPath(symbol: string, v: HistoryView): string {
  const base = `/map/${symbol}`;
  if (v.kind === "at") return `${base}/at/${fmtWhen(v.at)}`;
  if (v.kind === "replay") return `${base}/replay/${fmtWhen(v.from)}/${fmtWhen(v.to)}`;
  return base;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayLabel = (ms: number) => `${MONTHS[new Date(ms).getUTCMonth()]} ${new Date(ms).getUTCDate()}`;
const hm = (ms: number) => new Date(ms).toISOString().slice(11, 16);

/** "Dec 4" (UTC). */
export const fmtDay = dayLabel;
/** "Dec 4 14:00 UTC". */
export const fmtWhenLabel = (ms: number) => `${dayLabel(ms)} ${hm(ms)} UTC`;
/** "Dec 4 22:00 → 23:50 UTC", or "Dec 3 22:00 → Dec 4 06:00 UTC" across days. */
export function fmtRangeLabel(from: number, to: number): string {
  return dayLabel(from) === dayLabel(to) ? `${dayLabel(from)} ${hm(from)} → ${hm(to)} UTC` : `${dayLabel(from)} ${hm(from)} → ${dayLabel(to)} ${hm(to)} UTC`;
}

/** Page title and link-card text of a history view. */
export function historyMeta(symbol: string, v: HistoryView): { title: string; description: string } {
  if (v.kind === "at")
    return { title: `${symbol} liquidation map · ${fmtWhenLabel(v.at)}`, description: `The ${symbol} liquidation map as it stood at ${fmtWhenLabel(v.at)}: on-chain positions by liquidation price, against that hour's mark.` };
  if (v.kind === "replay")
    return { title: `${symbol} cascade replay · ${fmtRangeLabel(v.from, v.to)}`, description: `What the ${symbol} price move of ${fmtRangeLabel(v.from, v.to)} liquidated, replayed on the on-chain liquidation map at its start.` };
  return { title: `${symbol} liquidation map`, description: "" };
}

/** Upper bound for path validation in pages (they are cached, so they must not depend on the time of the request). */
export const ANY_TIME = Date.UTC(2100, 0, 1);

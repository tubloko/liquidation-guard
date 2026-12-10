// Hyperliquid liquidations of one account, from its public Info API (docs: for-developers/api/info-endpoint and the
// websocket types WsFill / FillLiquidation / WsLedgerLiquidation):
//   userFillsByTime        fills carry `liquidation: { liquidatedUser?, markPx, method: "market" | "backstop" }` when
//                          they were part of a liquidation; the account's own liquidations are the fills where
//                          liquidatedUser is the account (counterparties' fills name the liquidated user too).
//   userNonFundingLedgerUpdates  a `liquidation` delta { accountValue, leverageType, liquidatedPositions } is written
//                          for backstop liquidations (none for market liquidations in the accounts read 2026-12-10).
// Rules (docs/liq-cost.md, Hyperliquid's liquidation docs): a market liquidation sells on the book with no liquidation
// fee and the margin left stays with the trader: penalty = the trading fees of the liquidation fills. A backstop
// liquidation hands the position to the liquidator vault and the margin left goes with it: penalty = the account value
// in the ledger entry (for cross margin the first entry of a takeover holds the whole account value; later entries of
// the same takeover hold what was left).
import type { LiqEvent } from "./types";

export interface HlFill {
  coin: string;
  px: string;
  sz: string;
  side: string;
  time: number;
  dir?: string;
  fee: string;
  hash: string;
  startPosition?: string;
  liquidation?: { liquidatedUser?: string; markPx: string; method: string };
}
export interface HlLedger { time: number; hash: string; delta: { type: string; accountValue?: string; leverageType?: string; liquidatedPositions?: { coin: string; szi: string }[] } }

const n = (s: unknown) => {
  const x = typeof s === "string" ? Number(s) : typeof s === "number" ? s : NaN;
  return Number.isFinite(x) ? x : NaN;
};

export function isOwnLiquidation(f: HlFill, user: string): boolean {
  if (!f.liquidation || typeof f.liquidation !== "object") return false;
  const lu = f.liquidation.liquidatedUser;
  return lu === undefined || lu.toLowerCase() === user.toLowerCase();
}

/** One event per (L1 hash, coin) of the account's own liquidation fills, plus the ledger's backstop entries. */
export function hyperliquidLiquidations(user: string, fills: HlFill[], ledger: HlLedger[]): LiqEvent[] {
  const groups = new Map<string, HlFill[]>();
  for (const f of fills) {
    if (!isOwnLiquidation(f, user)) continue;
    const k = `${f.hash}|${f.coin}`;
    groups.set(k, [...(groups.get(k) ?? []), f]);
  }
  // Backstop takeovers: account value per hash (largest = the whole account value at the takeover).
  const backstop = new Map<string, number>();
  for (const l of ledger) {
    if (l?.delta?.type !== "liquidation") continue;
    const v = n(l.delta.accountValue);
    if (Number.isFinite(v)) backstop.set(l.hash, Math.max(backstop.get(l.hash) ?? 0, v));
  }
  const out: LiqEvent[] = [];
  const backstopSeen = new Set<string>();
  for (const fs of groups.values()) {
    const f0 = fs[0];
    const method = f0.liquidation!.method === "backstop" ? "backstop" : "market";
    const size = fs.reduce((s, f) => s + Math.abs(n(f.sz) * n(f.px)), 0);
    const fees = fs.reduce((s, f) => s + n(f.fee), 0);
    const start = n(f0.startPosition);
    const side: "long" | "short" | undefined = Number.isFinite(start) && start !== 0 ? (start > 0 ? "long" : "short") : f0.side === "A" ? "long" : "short";
    let penalty: number | null = Number.isFinite(fees) ? Math.max(0, fees) : null;
    let how = "Trading fees of the liquidation fills";
    if (method === "backstop") {
      // The account value goes once per takeover, on its first market.
      const av = backstop.get(f0.hash);
      penalty = av === undefined ? null : backstopSeen.has(f0.hash) ? 0 : av;
      backstopSeen.add(f0.hash);
      how = av === undefined ? "Backstop: margin left not in the ledger" : "Backstop: margin left taken with the position";
    }
    out.push({
      venue: "hyperliquid",
      time: Math.floor(Math.min(...fs.map((f) => f.time)) / 1000),
      market: f0.coin,
      side,
      sizeUsd: Number.isFinite(size) ? size : null,
      penaltyUsd: penalty,
      price: n(f0.px),
      kind: method === "backstop" ? "backstop" : "full",
      source: "api",
      how,
      account: user.toLowerCase(),
      tx: f0.hash,
    });
  }
  // A backstop entry whose fills fell outside the fills window: one row from the ledger alone.
  for (const l of ledger) {
    if (l?.delta?.type !== "liquidation" || backstopSeen.has(l.hash)) continue;
    backstopSeen.add(l.hash);
    const pos = l.delta.liquidatedPositions ?? [];
    out.push({
      venue: "hyperliquid",
      time: Math.floor(l.time / 1000),
      market: pos.map((p) => p.coin).join(", ") || "?",
      side: pos.length === 1 ? (n(pos[0].szi) > 0 ? "long" : "short") : undefined,
      sizeUsd: null,
      penaltyUsd: backstop.get(l.hash) ?? null,
      kind: "backstop",
      source: "api",
      how: "Backstop: margin left taken with the position",
      account: user.toLowerCase(),
      tx: l.hash,
    });
  }
  return out;
}

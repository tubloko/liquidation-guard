// Combined cockpit model: every watched wallet's Jupiter + Phoenix positions merged into one list, tagged by wallet.
// Pure (no I/O): the same functions build one wallet's view and the all-wallets view, so the totals of the combined
// view are by construction the sum of the per-wallet views (tested).
import type { JupiterWallet } from "../jupiter/positions";
import type { CustodySymbol } from "../jupiter/constants";
import type { Marks } from "../jupiter/prices";
import { lastHourFundingCost, type FundingHourlyEvent, type PhoenixAccount } from "../phoenix/client";
import type { MarketMap } from "../data/mapSchema";
import { aheadInQueue, type SideSum } from "../data/queries";
import type { MeasuredRate } from "../risk-core/carryWindow";
import { unifyJupiter, unifyPhoenix } from "../risk-core/unify";
import type { UnifiedPosition } from "../risk-core/types";
import { whatIfFromJupiter, whatIfFromPhoenix, type WhatIfPosition } from "../risk-core/whatIf";
import type { WalletTag } from "../watchlist/types";

export type CockpitRow = UnifiedPosition & { ahead: SideSum | null; wallet?: WalletTag; owner: string; venueId: string };

export interface WalletData {
  jup?: JupiterWallet;
  phx?: PhoenixAccount;
  funding?: FundingHourlyEvent[];
}

/** Position ids are scoped by wallet: Phoenix ids ("phx:<sub>:<symbol>") repeat across wallets, Jupiter PDAs do not. */
export const scopedId = (owner: string, venueId: string) => `${owner}|${venueId}`;
export const venueIdOf = (id: string) => id.slice(id.indexOf("|") + 1);
export const ownerOf = (id: string) => id.slice(0, id.indexOf("|"));

export interface RowContext {
  marks: Marks;
  rates: Partial<Record<CustodySymbol, MeasuredRate>>;
  maps: Partial<Record<string, MarketMap>>;
}

export function walletRows(owner: string, d: WalletData, ctx: RowContext, tag?: WalletTag): CockpitRow[] {
  const out: CockpitRow[] = [];
  for (const p of d.jup?.positions ?? []) {
    const u = unifyJupiter(p, ctx.marks[p.market] ?? null, ctx.rates, d.jup!.source);
    const map = ctx.maps[p.market];
    const ahead = map && u.markPrice !== null && u.liquidationPrice !== null ? aheadInQueue(map, p.side, u.markPrice, u.liquidationPrice) : null;
    out.push({ ...u, id: scopedId(owner, u.id), venueId: u.id, owner, ahead, wallet: tag });
  }
  for (const p of d.phx?.positions ?? []) {
    const f = d.funding ? lastHourFundingCost(d.funding, p.symbol, p.side, p.size) : null;
    const u = unifyPhoenix(p, f);
    out.push({ ...u, id: scopedId(owner, u.id), venueId: u.id, owner, ahead: null, wallet: tag });
  }
  return out;
}

export function walletWhatIf(owner: string, d: WalletData, marks: Marks): WhatIfPosition[] {
  const out: WhatIfPosition[] = [];
  for (const p of d.jup?.positions ?? []) {
    const m = marks[p.market];
    if (m) {
      const w = whatIfFromJupiter(p, m);
      out.push({ ...w, id: scopedId(owner, w.id) });
    }
  }
  for (const p of d.phx?.positions ?? []) {
    const w = whatIfFromPhoenix(p);
    if (w) out.push({ ...w, id: scopedId(owner, w.id) });
  }
  return out;
}

/** Closest to liquidation first; unknown distances last. */
export const byRisk = (a: { distance: number | null }, b: { distance: number | null }) => (a.distance ?? Infinity) - (b.distance ?? Infinity);

export interface Merged {
  rows: CockpitRow[];
  whatIf: WhatIfPosition[];
  /** position id -> wallet (for the what-if chips and markers). */
  tags: Record<string, WalletTag>;
}

/** All wallets (in watchlist order) merged; `only` keeps one wallet (filter). */
export function mergeWallets(
  wallets: { address: string; data: WalletData | undefined; tag: WalletTag }[],
  ctx: RowContext,
  only: string | null = null,
): Merged {
  const rows: CockpitRow[] = [], whatIf: WhatIfPosition[] = [], tags: Record<string, WalletTag> = {};
  for (const w of wallets) {
    if (!w.data || (only && w.address !== only)) continue;
    rows.push(...walletRows(w.address, w.data, ctx, w.tag));
    for (const p of walletWhatIf(w.address, w.data, ctx.marks)) {
      whatIf.push(p);
      tags[p.id] = w.tag;
    }
  }
  rows.sort(byRisk);
  return { rows, whatIf, tags };
}

export interface Totals {
  positions: number;
  size: number;
  /** null when no position has a burn figure. */
  burn: number | null;
  closest: CockpitRow | null;
  wallets: number;
}

export function totals(rows: CockpitRow[]): Totals {
  const size = rows.reduce((s, r) => s + r.sizeUsd, 0);
  const burns = rows.filter((r) => r.burnPerHourUsd !== null);
  const burn = burns.length ? burns.reduce((s, r) => s + (r.burnPerHourUsd ?? 0), 0) : null;
  const closest = rows.filter((r) => r.distance !== null).sort(byRisk)[0] ?? null;
  return { positions: rows.length, size, burn, closest, wallets: new Set(rows.map((r) => r.owner)).size };
}

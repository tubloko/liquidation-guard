// get_positions for Ask Krok: one consented wallet, every venue the site reads, through the same readers as the
// cockpit and the Telegram worker (packages/core lending / GMTrade / Jupiter decoders, Phoenix's and Hyperliquid's
// public APIs), on Ask's read-only RPC (lib/ask/rpc.ts). Fail closed as the worker does: a venue that cannot be read is
// listed under "not_read", never as "no positions".
// What the model gets: labels (P1… perps, L1… borrow positions) and numbers; no wallet, position or account address.
// Jupiter Perps: positions and liquidation prices from chain; the current price is SOL's chain price (Kamino's Scope
// feed) for SOL markets, none for BTC/ETH: no Jupiter API content is passed on (licence; plan §3).
import { fetchPhoenixAccount, PhoenixHttpError } from "../phoenix/client";
import type { PhoenixAccount } from "@kroklabs/core/phoenix/trader";
import { unifyJupiter, unifyPhoenix } from "@kroklabs/core/risk-core/unify";
import type { UnifiedPosition } from "@kroklabs/core/risk-core/types";
import type { LiqCost } from "@kroklabs/core/risk-core/liqCost";
import { buildJupiterWallet, walletAccountKeys, type JupiterWallet } from "@kroklabs/core/jupiter/positions";
import { discover as discoverLending, readWallets as readLending, type LendingWallet } from "@kroklabs/core/lending/wallet";
import { discover as discoverGm, readWallets as readGm, type GmtradeWallet } from "@kroklabs/core/gmtrade/wallet";
import type { HlWallet } from "@kroklabs/core/hyperliquid/wallet";
import { lendingRows, type LendingRow } from "../lending/rows";
import { gmtradeRows } from "../gmtrade/rows";
import { hyperliquidRows } from "../hyperliquid/rows";
import { positionPair, PROTOCOL_NAME } from "../lending/labels";
import { fetchPrices } from "../gmtrade/fetchPrices";
import { readHyperliquidWallet } from "../alerts/readWallet";
import { isEvmAddress } from "../address";
import { chainSolPrice, gmtradeIo, lendingIo, type AskRpc } from "./rpc";

export interface PositionRef {
  /** P1… / L1… as the model sees it. */
  label: string;
  /** The venue's position id ("kamino:<obligation>", "jup:<account>", "hl:<market>" …): the board row is "<wallet>|<id>". */
  id: string;
  kind: "perps" | "lending";
  venue: string;
  /** Lending: protocol and its account (the scenario tool re-reads it). */
  protocol?: "kamino" | "marginfi" | "jlend";
  account?: string;
}

export interface WalletPositions {
  at: string;
  refs: PositionRef[];
  /** What the model sees. */
  view: Record<string, unknown>;
}

export interface PositionDeps {
  lending(wallet: string): Promise<LendingWallet>;
  jupiter(wallet: string): Promise<JupiterWallet>;
  solPrice(): Promise<number | null>;
  phoenix(wallet: string): Promise<PhoenixAccount | null>;
  gmtrade(wallet: string): Promise<GmtradeWallet>;
  hyperliquid(wallet: string): Promise<HlWallet>;
}

const TIMEOUT_MS = 8000;
const withTimeout = <T>(p: Promise<T>, ms = TIMEOUT_MS * 2): Promise<T> =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error("timed out")), ms))]);

/** The production readers over Ask's RPC (Phoenix and Hyperliquid: their public APIs, as the cockpit). */
export function positionDeps(rpc: Required<AskRpc>): PositionDeps {
  return {
    async lending(wallet) {
      const io = lendingIo(rpc);
      const d = await discoverLending(wallet, io);
      return (await readLending([{ owner: wallet, discovery: d }], io)).wallets[wallet];
    },
    jupiter: async (wallet) => buildJupiterWallet(wallet, 0, await rpc.gma(walletAccountKeys(wallet)), Math.floor(Date.now() / 1000)),
    solPrice: async () => (await chainSolPrice(rpc))?.price ?? null,
    async phoenix(wallet) {
      try {
        return await fetchPhoenixAccount(wallet);
      } catch (e) {
        if (e instanceof PhoenixHttpError && e.status === 404) return null;
        throw e;
      }
    },
    async gmtrade(wallet) {
      const io = gmtradeIo(rpc, (mints) => fetchPrices(mints, { signal: AbortSignal.timeout(TIMEOUT_MS) }));
      const d = await discoverGm(wallet, io);
      const w = (await readGm([{ owner: wallet, discovery: d }], io)).wallets[wallet];
      if (w.failed || w.pending) throw new Error(w.failed ? "listing failed" : "listing rate-limited");
      return w;
    },
    hyperliquid: readHyperliquidWallet,
  };
}

const r2 = (x: number | null | undefined) => (x === null || x === undefined || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);
const pct = (f: number | null | undefined) => (f === null || f === undefined || !Number.isFinite(f) ? null : Math.round(f * 10_000) / 100);
const price = (x: number | null | undefined) => (x === null || x === undefined || !Number.isFinite(x) ? null : x >= 1 ? r2(x) : Number(x.toPrecision(4)));
const why = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/https?:\/\/\S+/g, "[url]").slice(0, 80);

export function liqCostView(c: LiqCost | null | undefined) {
  if (!c) return null;
  return {
    penalty_usd: r2(c.penaltyUsd),
    penalty_rate_pct: pct(c.penaltyRate),
    liquidated_value_usd: r2(c.liquidatedValueUsd),
    total_usd: r2(c.totalUsd),
    partial: c.partial,
    per_1pct_past_liquidation_price: !!c.perPct,
    up_to: !!c.upTo,
    rule: c.note,
  };
}

const VENUE = { jupiter: "Jupiter Perps", phoenix: "Phoenix", gmtrade: "GMTrade", hyperliquid: "Hyperliquid" } as const;

function perpsView(u: UnifiedPosition, label: string) {
  return {
    label,
    venue: VENUE[u.venue as keyof typeof VENUE] ?? u.venue,
    market: u.market,
    side: u.side,
    size_usd: r2(u.sizeUsd),
    collateral_usd: r2(u.collateralUsd),
    leverage: u.collateralUsd ? Math.round((u.sizeUsd / u.collateralUsd) * 10) / 10 : null,
    entry_price: price(u.entryPrice),
    mark_price: price(u.markPrice),
    liquidation_price: price(u.liquidationPrice),
    distance_pct: pct(u.distance),
    pnl_usd: r2(u.pnlUsd),
    burn_per_hour_usd: r2(u.burnPerHourUsd),
    state: u.state,
    ...(u.unverified ? { unverified: u.unverifiedWhy ?? true } : null),
    if_liquidated: liqCostView(u.liqCost),
  };
}

function lendingView(r: LendingRow, label: string) {
  const legs = (ls: LendingRow["collateral"]) => ls.map((l) => ({ token: l.symbol, amount: Number(l.amount.toPrecision(6)), usd: r2(l.usd) }));
  return {
    label,
    venue: PROTOCOL_NAME[r.protocol],
    market: r.market,
    pair: positionPair(r),
    collateral: legs(r.collateral),
    debt: legs(r.debt),
    collateral_usd: r2(r.collateralUsd),
    debt_usd: r2(r.debtUsd),
    health: r2(r.health),
    buffer_pct: pct(r.buffer),
    ltv_pct: pct(r.ltv),
    liquidation_ltv_pct: pct(r.liqLtv),
    sol_price_usd: price(r.solPrice),
    liquidates_if_sol: r.trigger === "sol-down" ? "falls" : r.trigger === "sol-up" ? "rises" : null,
    liquidates_at_sol_usd: price(r.liqPrice),
    distance_pct: pct(r.distance),
    state: r.state,
    trigger: r.trigger,
    if_liquidated: liqCostView(r.liqCost),
  };
}

/** Reads every venue of `wallet` (EVM: Hyperliquid only). `focus`: a position id to list first (a card's ✦ question). */
export async function readPositions(wallet: string, deps: PositionDeps, now = Date.now(), focus?: string | null): Promise<WalletPositions> {
  const notRead: string[] = [];
  const perps: UnifiedPosition[] = [];
  const lending: LendingRow[] = [];
  if (isEvmAddress(wallet)) {
    try {
      perps.push(...hyperliquidRows(wallet, { data: await withTimeout(deps.hyperliquid(wallet)), at: now }, now).map((r) => ({ ...r, id: r.venueId })));
    } catch (e) {
      notRead.push(`Hyperliquid: ${why(e)}`);
    }
  } else {
    const [jup, sol, phx, lend, gmt] = await Promise.allSettled([
      withTimeout(deps.jupiter(wallet)),
      withTimeout(deps.solPrice()),
      withTimeout(deps.phoenix(wallet)),
      withTimeout(deps.lending(wallet)),
      withTimeout(deps.gmtrade(wallet)),
    ]);
    const solPrice = sol.status === "fulfilled" ? sol.value : null;
    if (jup.status === "fulfilled") for (const p of jup.value.positions) perps.push(unifyJupiter(p, p.market === "SOL" ? solPrice : null));
    else notRead.push(`Jupiter Perps: ${why(jup.reason)}`);
    if (phx.status === "fulfilled") for (const p of phx.value?.positions ?? []) perps.push(unifyPhoenix(p, null));
    else notRead.push(`Phoenix: ${why(phx.reason)}`);
    if (gmt.status === "fulfilled") perps.push(...gmtradeRows(wallet, { data: gmt.value, at: now }, now).map((r) => ({ ...r, id: r.venueId })));
    else notRead.push(`GMTrade: ${why(gmt.reason)}`);
    if (lend.status === "fulfilled") {
      lending.push(...lendingRows(wallet, { data: lend.value, at: now }, now));
      for (const [p, err] of Object.entries(lend.value.failed)) if (err) notRead.push(`${PROTOCOL_NAME[p as keyof typeof PROTOCOL_NAME]}: ${why(err)}`);
      // A protocol whose listing was rate-limited is unknown, not empty (the same rule as the board).
      for (const p of Object.keys(lend.value.pending ?? {})) notRead.push(`${PROTOCOL_NAME[p as keyof typeof PROTOCOL_NAME]}: not listed yet (the chain read was rate-limited)`);
    } else notRead.push(`Lending (Kamino, marginfi, Jupiter Lend): ${why(lend.reason)}`);
  }
  const first = <T extends { id: string }>(xs: T[]) => (focus ? [...xs.filter((x) => x.id === focus), ...xs.filter((x) => x.id !== focus)] : xs);
  const refs: PositionRef[] = [];
  const perpsOut = first(perps).map((u, i) => {
    const label = `P${i + 1}`;
    refs.push({ label, id: u.id, kind: "perps", venue: VENUE[u.venue as keyof typeof VENUE] ?? u.venue });
    return perpsView(u, label);
  });
  const lendingOut = first(lending.map((r) => ({ ...r, id: r.id }))).map((r, i) => {
    const label = `L${i + 1}`;
    refs.push({ label, id: r.id, kind: "lending", venue: PROTOCOL_NAME[r.protocol], protocol: r.protocol, account: r.account });
    return lendingView(r, label);
  });
  const at = new Date(now).toISOString();
  const jupNoPrice = perps.some((u) => u.venue === "jupiter" && u.markPrice === null);
  return {
    at,
    refs,
    view: {
      fetched: { read_at: at },
      perps: perpsOut,
      borrow: lendingOut,
      not_read: notRead,
      ...(jupNoPrice ? { note: "Jupiter Perps BTC/ETH: no live price is read here, so distance is not shown; the liquidation price is exact." } : null),
      ...(focus && refs.some((r) => r.id === focus) ? { asked_about: refs.find((r) => r.id === focus)!.label } : null),
    },
  };
}

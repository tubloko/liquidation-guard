// Ask Krok's tools (plan §3), all read-only. Custom tools run here on our server; web_search / web_fetch run at
// Anthropic. Wallet tools are offered only with a consented wallet; web tools only WITHOUT one (wallet data and the open
// web never meet in one request: no exfiltration through search queries or fetched pages).
//   get_positions      every venue the site reads (lib/ask/positions.ts)
//   lending_scenario   Kamino / marginfi: repay, deposit or target buffer, with the action sheets' math
//   liquidation_cost   what a liquidation would cost a position (packages/core/src/risk-core/liqCost.ts)
//   market_levels      the map's liquidation levels, lending levels and recent liquidations (our snapshots)
//   propose_action     a button to OUR action sheet for a position; the user opens it, reviews and signs there
// The model sees labels (P1, L1) and numbers only; addresses stay on the server and in the user's own browser.
import { readObligation } from "@kroklabs/core/kamino/read";
import { readAccount as readMarginfi } from "@kroklabs/core/marginfi/read";
import { afterDeposit, afterRepay, depositForBuffer, metrics, repayForBuffer, type KMetrics, type KState, type WeightedLeg } from "@kroklabs/core/kamino/math";
import type { MarketMap } from "@kroklabs/core/map/schema";
import type { LendingMap } from "../data/lendingSchema";
import type { LiqFeed } from "../liqHistory/feed";
import { lendingLevels, perpsLevels } from "../publicApi/levels";
import { recentLiquidations } from "../publicApi/liquidations";
import { readPositions, type PositionDeps, type PositionRef, type WalletPositions } from "./positions";
import type { AskRpc } from "./rpc";
import type { AskAction } from "./shared";

// ---- definitions (frozen: part of the cached prefix) ---------------------------------------------------------------
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object" as const, properties, required, additionalProperties: false });

export const WALLET_TOOLS = [
  {
    name: "get_positions",
    description: "Reads the shared wallet's open positions on every venue Krok Labs covers (Jupiter Perps, Phoenix, GMTrade, Hyperliquid, Kamino, marginfi, Jupiter Lend) from chain and the venues' public APIs now, with the Krok Labs calculator's liquidation price, distance, buffer and liquidation cost. Positions are labelled P1… (perps) and L1… (borrow). Call it first for any question about the user's positions.",
    input_schema: obj({}),
  },
  {
    name: "lending_scenario",
    description: "For a Kamino or marginfi borrow position (L-label): re-reads it from chain and computes, with the action sheet's math, what repaying or depositing an amount changes, or how much to repay or deposit to reach a target buffer. Read-only.",
    input_schema: obj(
      {
        position: { type: "string", description: "L-label from get_positions, e.g. L1" },
        action: { type: "string", enum: ["repay", "deposit", "target_buffer"] },
        amount_usd: { type: "number", description: "US dollars to repay or deposit (repay / deposit)." },
        token: { type: "string", description: "Debt token to repay or collateral token to deposit (default: the largest)." },
        target_buffer_pct: { type: "number", description: "Target buffer in percent, 1-95 (target_buffer)." },
      },
      ["position", "action"],
    ),
  },
  {
    name: "liquidation_cost",
    description: "What a liquidation would cost one position at its liquidation price (penalty, how much is liquidated, the venue's rule), from the Krok Labs calculator. An estimate.",
    input_schema: obj({ position: { type: "string", description: "P- or L-label from get_positions" } }, ["position"]),
  },
  {
    name: "propose_action",
    description: "Shows the user a button that brings up Krok Labs' own action sheet for a position (Kamino / marginfi: repay or add collateral; Jupiter Perps: add collateral, with reduce in the same sheet; Hyperliquid: add margin). The user reviews, simulates and signs there; nothing is prepared or sent by you. Use it only when the user asks how to make that change or asks to open it.",
    input_schema: obj({ position: { type: "string" }, action: { type: "string", enum: ["repay", "add"] } }, ["position", "action"]),
  },
];

export const MARKET_TOOL = {
  name: "market_levels",
  description: "Krok Labs' own market data: where Jupiter Perps positions would be liquidated (the liquidation map, price buckets), the SOL lending liquidation levels (Kamino, marginfi, Jupiter Lend) and the latest liquidations across venues. Snapshots every ~10 min (lending ~3 h).",
  input_schema: obj({
    market: { type: "string", enum: ["SOL", "BTC", "ETH"] },
    include: { type: "array", items: { type: "string", enum: ["perps", "lending", "liquidations"] }, description: "Default: all that exist for the market." },
  }, ["market"]),
};

/** Protocol and docs sites web_fetch may open (plan §3: allowed_domains for fetch). Subdomains included. */
export const FETCH_DOMAINS = [
  "kamino.finance", "kamino.com", "marginfi.com", "jup.ag", "phoenix.trade", "hyperliquid.xyz", "hyperliquid.gitbook.io",
  "gmtrade.xyz", "solana.com", "drift.trade", "save.finance", "ethereum.org", "aave.com", "makerdao.com", "sky.money",
  "kroklabs.com", "coindesk.com", "theblock.co", "decrypt.co",
];
export const WEB_TOOLS = [
  { type: "web_search_20260209" as const, name: "web_search" as const, max_uses: 2 },
  { type: "web_fetch_20260209" as const, name: "web_fetch" as const, max_uses: 2, allowed_domains: FETCH_DOMAINS, citations: { enabled: true }, max_content_tokens: 6000 },
];

// ---- running -------------------------------------------------------------------------------------------------------
export interface MarketDeps {
  perps(symbol: string): Promise<MarketMap | null>;
  lending(symbol: string): Promise<LendingMap | null>;
  feed(): Promise<LiqFeed | null>;
  solPrice(): Promise<number | null>;
}

export interface ToolCtx {
  wallet: string | null;
  focus: string | null;
  rpc: Required<AskRpc>;
  positions: PositionDeps;
  markets: MarketDeps;
  now: () => number;
  /** One positions read per question. */
  read?: Promise<WalletPositions>;
}

export type ToolRun =
  | { ok: true; name: string; at: string; result: Record<string, unknown>; ids?: string[]; action?: AskAction }
  | { ok: false; error: string };

const r2 = (x: number | null | undefined) => (x === null || x === undefined || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);
const pct = (f: number | null | undefined) => (f === null || f === undefined || !Number.isFinite(f) ? null : Math.round(f * 10_000) / 100);
const price = (x: number | null | undefined) => (x === null || x === undefined || !Number.isFinite(x) ? null : x >= 1 ? r2(x) : Number(x.toPrecision(4)));
const amount = (x: number) => Number(x.toPrecision(6));
const str = (o: Record<string, unknown>, k: string) => (typeof o[k] === "string" ? (o[k] as string).trim() : undefined);
const num = (o: Record<string, unknown>, k: string) => {
  const v = typeof o[k] === "string" ? Number(o[k]) : o[k];
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
};

async function positionsOf(ctx: ToolCtx): Promise<WalletPositions> {
  if (!ctx.wallet) throw new Error("no wallet is shared");
  ctx.read ??= readPositions(ctx.wallet, ctx.positions, ctx.now(), ctx.focus);
  return ctx.read;
}
async function refOf(ctx: ToolCtx, label: unknown): Promise<PositionRef | string> {
  if (typeof label !== "string" || !/^[PL]\d{1,2}$/i.test(label.trim())) return "position must be a label from get_positions, like P1 or L1";
  const read = await positionsOf(ctx);
  const ref = read.refs.find((r) => r.label === label.trim().toUpperCase());
  return ref ?? `no position ${label}; get_positions found ${read.refs.map((r) => r.label).join(", ") || "none"}`;
}

function metricsView(m: KMetrics, solPrice: number | null) {
  return {
    collateral_usd: r2(m.collateralUsd),
    debt_usd: r2(m.debtUsd),
    health: r2(m.health),
    buffer_pct: pct(m.buffer),
    liquidates_if_sol: m.direction === "down" ? "falls" : m.direction === "up" ? "rises" : null,
    liquidates_at_sol_usd: price(m.liqPrice),
    distance_pct: pct(m.distance),
    sol_move_usd: m.liqPrice !== null && solPrice ? r2(Math.abs(solPrice - m.liqPrice)) : null,
  };
}
const delta = (a: KMetrics, b: KMetrics) => ({
  liq_price_change_usd: a.liqPrice !== null && b.liqPrice !== null ? r2(b.liqPrice - a.liqPrice) : null,
  distance_change_pct_points: a.distance !== null && b.distance !== null ? pct(b.distance - a.distance) : null,
  buffer_change_pct_points: a.buffer !== null && b.buffer !== null ? pct(b.buffer - a.buffer) : null,
});
const legOut = (l: WeightedLeg) => ({ token: l.symbol, amount: amount(l.amount), price_usd: price(l.price), usd: r2(l.amount * l.price) });
const pick = (legs: WeightedLeg[], token?: string) =>
  token ? legs.find((l) => l.symbol.toLowerCase() === token.toLowerCase()) : [...legs].sort((a, b) => b.amount * b.price - a.amount * a.price)[0];

async function lendingScenario(input: Record<string, unknown>, ctx: ToolCtx): Promise<ToolRun> {
  const ref = await refOf(ctx, input.position);
  if (typeof ref === "string") return { ok: false, error: ref };
  if (ref.kind !== "lending" || (ref.protocol !== "kamino" && ref.protocol !== "marginfi") || !ref.account) return { ok: false, error: `${ref.label} is not a Kamino or marginfi position; scenarios exist for those two` };
  const action = str(input, "action");
  if (action !== "repay" && action !== "deposit" && action !== "target_buffer") return { ok: false, error: "action must be repay, deposit or target_buffer" };
  let s: KState;
  try {
    if (ref.protocol === "kamino") {
      const f = await readObligation(ref.account, ctx.rpc.gma);
      if (f.obligation.owner !== ctx.wallet) return { ok: false, error: "this position does not belong to the shared wallet" };
      s = f.state;
    } else {
      const f = await readMarginfi(ref.account, ctx.rpc.gmo);
      if (f.account.authority !== ctx.wallet) return { ok: false, error: "this position does not belong to the shared wallet" };
      s = f.state;
    }
  } catch {
    return { ok: false, error: "could not read this position from chain right now" };
  }
  const now = metrics(s);
  const at = new Date(ctx.now()).toISOString();
  const result: Record<string, unknown> = {
    position: ref.label,
    protocol: ref.venue,
    fetched: { read_at: at, sol_price_usd: price(s.solPrice), collateral: s.collateral.map(legOut), debt: s.debt.map(legOut) },
    calc: metricsView(now, s.solPrice),
  };
  const token = str(input, "token");
  if (action === "target_buffer") {
    const t = num(input, "target_buffer_pct");
    if (t === undefined || t < 1 || t > 95) return { ok: false, error: "target_buffer_pct must be 1-95" };
    const debt = pick(s.debt, token) ?? pick(s.debt);
    const coll = pick(s.collateral, token) ?? pick(s.collateral);
    const rep = debt ? repayForBuffer(s, debt.reserve, t / 100) : null;
    const dep = coll ? depositForBuffer(s, coll.reserve, t / 100) : null;
    result.scenario = {
      target_buffer_pct: t,
      repay: rep && debt ? { token: debt.symbol, amount: amount(rep.tokens), usd: r2(rep.usd), not_enough_debt_to_reach_target: !!rep.short } : null,
      deposit: dep && coll && Number.isFinite(dep.usd) ? { token: coll.symbol, amount: amount(dep.tokens), usd: r2(dep.usd) } : null,
    };
  } else {
    const usd = num(input, "amount_usd");
    if (usd === undefined || usd <= 0 || usd > 1e9) return { ok: false, error: "amount_usd must be a positive number of US dollars" };
    const legs = action === "repay" ? s.debt : s.collateral;
    const leg = pick(legs, token);
    if (!leg) return { ok: false, error: legs.length ? `no ${token} ${action === "repay" ? "debt" : "collateral"}; tokens: ${legs.map((l) => l.symbol).join(", ")}` : `no ${action === "repay" ? "debt" : "collateral"}` };
    const capped = action === "repay" ? Math.min(usd, leg.amount * leg.price) : usd;
    const tokens = capped / leg.price;
    const after = action === "repay" ? afterRepay(s, leg.reserve, tokens) : afterDeposit(s, leg.reserve, tokens);
    const m2 = metrics(after);
    result.scenario = { action, token: leg.symbol, usd: r2(capped), amount: amount(tokens), capped_at_debt: action === "repay" && usd > capped, after: metricsView(m2, s.solPrice), ...delta(now, m2) };
  }
  return { ok: true, name: `${ref.venue} ${ref.label}`, at, result, ids: [ref.id] };
}

/** What the site's sheets do per venue (the banner a button leads to offers exactly these). */
const ACTIONS: Record<string, ("repay" | "add")[]> = { kamino: ["repay", "add"], marginfi: ["repay", "add"], jup: ["add"], hl: ["add"] };

export async function runTool(name: string, raw: unknown, ctx: ToolCtx): Promise<ToolRun> {
  const input = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  try {
    switch (name) {
      case "get_positions": {
        const read = await positionsOf(ctx);
        return { ok: true, name: "Your positions", at: read.at, result: read.view, ids: read.refs.map((r) => r.id) };
      }
      case "lending_scenario":
        return await lendingScenario(input, ctx);
      case "liquidation_cost": {
        const ref = await refOf(ctx, input.position);
        if (typeof ref === "string") return { ok: false, error: ref };
        const read = await positionsOf(ctx);
        const list = (ref.kind === "perps" ? read.view.perps : read.view.borrow) as { label: string; if_liquidated: unknown; venue: string }[];
        const v = list.find((x) => x.label === ref.label);
        return { ok: true, name: `${ref.venue} ${ref.label}`, at: read.at, result: { position: ref.label, venue: ref.venue, if_liquidated: v?.if_liquidated ?? null, estimate: "at the liquidation price, by the venue's published rule" }, ids: [ref.id] };
      }
      case "propose_action": {
        const ref = await refOf(ctx, input.position);
        if (typeof ref === "string") return { ok: false, error: ref };
        const act = str(input, "action") as "repay" | "add" | undefined;
        const venueKey = ref.id.slice(0, ref.id.indexOf(":"));
        const allowed = ACTIONS[venueKey] ?? [];
        if (!act || !allowed.includes(act)) return { ok: false, error: allowed.length ? `${ref.venue} supports: ${allowed.join(", ")}` : `the site has no action sheet for ${ref.venue}` };
        const action: AskAction = { label: ref.label, id: ref.id, act, venue: ref.venue };
        return { ok: true, name: `${ref.venue} ${ref.label}`, at: new Date(ctx.now()).toISOString(), result: { shown: `A button under your answer opens the ${ref.venue} sheet for ${ref.label}. The user reviews, simulates and signs there.` }, ids: [ref.id], action };
      }
      case "market_levels":
        return await marketLevels(input, ctx);
      default:
        return { ok: false, error: "unknown tool" };
    }
  } catch (e) {
    return { ok: false, error: e instanceof Error && /no wallet/.test(e.message) ? "no wallet is shared for this question" : "could not read this right now" };
  }
}

async function marketLevels(input: Record<string, unknown>, ctx: ToolCtx): Promise<ToolRun> {
  const market = (str(input, "market") ?? "SOL").toUpperCase();
  if (!["SOL", "BTC", "ETH"].includes(market)) return { ok: false, error: "market must be SOL, BTC or ETH" };
  const inc = Array.isArray(input.include) && input.include.length ? (input.include as string[]) : ["perps", "lending", "liquidations"];
  const now = ctx.now();
  const result: Record<string, unknown> = { market };
  const [map, lend, feed, sol] = await Promise.all([
    inc.includes("perps") ? ctx.markets.perps(market).catch(() => null) : null,
    inc.includes("lending") && market === "SOL" ? ctx.markets.lending(market).catch(() => null) : null,
    inc.includes("liquidations") ? ctx.markets.feed().catch(() => null) : null,
    market === "SOL" ? ctx.markets.solPrice().catch(() => null) : null,
  ]);
  if (sol) result.fetched = { sol_price_usd: price(sol), source: "Kamino's on-chain SOL price, read now" };
  const top = <T>(xs: T[], v: (x: T) => number, n = 5) => [...xs].filter((x) => v(x) > 0).sort((a, b) => v(b) - v(a)).slice(0, n);
  if (map) {
    const L = perpsLevels(map, now);
    const walls = (side: "long" | "short") => top(L.buckets, (b) => b[side].usd).map((b) => ({ from_price: b.from, to_price: b.to, usd: b[side].usd, positions: b[side].positions }));
    const near = sol
      ? {
          nearest_long_walls_below: L.buckets.filter((b) => b.to <= sol && b.long.usd >= L.totals.long.usd * 0.02).sort((a, b) => b.to - a.to).slice(0, 3).map((b) => ({ from_price: b.from, to_price: b.to, usd: b.long.usd, positions: b.long.positions })),
          nearest_short_walls_above: L.buckets.filter((b) => b.from >= sol && b.short.usd >= L.totals.short.usd * 0.02).sort((a, b) => a.from - b.from).slice(0, 3).map((b) => ({ from_price: b.from, to_price: b.to, usd: b.short.usd, positions: b.short.positions })),
        }
      : null;
    result.perps_map = {
      venue: "Jupiter Perps",
      snapshot_at: L.asOf,
      age_minutes: Math.round(L.ageSeconds / 60),
      freshness: L.freshness,
      open_positions: L.totals.long.positions + L.totals.short.positions,
      longs_usd: L.totals.long.usd,
      shorts_usd: L.totals.short.usd,
      largest_long_walls: walls("long"),
      largest_short_walls: walls("short"),
      ...(near ?? { note: "no live price is read for this market here; walls are listed by size" }),
      meaning: "long walls: longs liquidated if the price falls into the range; short walls: shorts liquidated if it rises into it",
    };
  }
  if (lend) {
    const L = lendingLevels(lend, now);
    result.lending_levels = {
      snapshot_at: L.asOf,
      age_minutes: Math.round(L.ageSeconds / 60),
      reference_sol_price_usd: L.referencePrice,
      debt_liquidated_if_sol_falls_usd: L.totals.solFalls.debtUsd,
      borrowers_if_sol_falls: L.totals.solFalls.borrowers,
      largest_levels_if_sol_falls: top(L.buckets, (b) => b.solFalls.debtUsd).map((b) => ({ from_price: b.from, to_price: b.to, debt_usd: b.solFalls.debtUsd, borrowers: b.solFalls.borrowers })),
      protocols: Object.values(L.protocols).map((p) => ({ name: p!.name, debt_if_sol_falls_usd: p!.totals.solFalls.debtUsd, liquidatable_now_usd: p!.liquidatableNow.debtUsd })),
    };
  }
  if (feed) {
    const R = recentLiquidations(feed, { limit: 8, venue: null, market }, now);
    result.recent_liquidations = {
      feed_at: R.asOf,
      freshness: R.freshness,
      last_24h: { count: R.last24h.count, size_usd: R.last24h.sizeUsd, penalty_usd: R.last24h.penaltyUsd },
      latest: R.liquidations.map((l) => ({ venue: l.venueName, time: l.time, market: l.market, side: l.side, size_usd: r2(l.sizeUsd), penalty_usd: r2(l.penaltyUsd) })),
    };
  }
  if (!map && !lend && !feed) return { ok: false, error: "the map snapshots could not be read right now" };
  return { ok: true, name: `Krok Labs map ${market}`, at: new Date(now).toISOString(), result };
}

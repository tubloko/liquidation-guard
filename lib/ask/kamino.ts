// The spike's one tool (plan §8): kamino_scenario. Reads one Kamino obligation of the consented wallet fresh from chain
// (lib/kamino/read.ts: 3 getMultipleAccounts, the action sheet's own reader), checks that the wallet owns it, and
// computes with the action sheet's math (lib/kamino/math.ts metrics, afterRepay): SOL liquidation price, distance,
// buffer, and the same after repaying an amount. Read-only: it builds no transaction.
// The model sees positions as K1, K2 …; obligation and wallet addresses never reach it. Chain values sit under
// "fetched" (labelled "Fetched now"), computed values under "calc" / "after_repay" ("Krok Labs calculator").
import { KAMINO_MAIN_MARKET } from "@kroklabs/core/lending/kamino";
import { readObligation } from "@kroklabs/core/kamino/read";
import { afterRepay, metrics, type KMetrics, type KState, type WeightedLeg } from "@kroklabs/core/kamino/math";
import type { AskRpc } from "./rpc";

export const KAMINO_TOOL = {
  name: "kamino_scenario",
  description:
    "Reads one Kamino borrow position of the shared wallet from chain now and computes, with the Krok Labs calculator, " +
    "its SOL liquidation price, distance (how far SOL must move to liquidate it) and buffer. With repay_usd it also " +
    "computes the same numbers after repaying that many US dollars of one debt token. Read-only.",
  input_schema: {
    type: "object" as const,
    properties: {
      position: { type: "string", description: "Position label from the user's message: K1, K2 …" },
      repay_usd: { type: "number", description: "US dollars of debt to repay in the scenario (optional)." },
      repay_token: { type: "string", description: "Debt token to repay, e.g. USDC (optional; default: the largest debt)." },
    },
    required: ["position"],
    additionalProperties: false,
  },
};

export interface KaminoInput { position: string; repay_usd?: number; repay_token?: string }
export function parseKaminoInput(x: unknown): KaminoInput | string {
  if (!x || typeof x !== "object" || Array.isArray(x)) return "input must be an object";
  const o = x as Record<string, unknown>;
  if (typeof o.position !== "string" || !/^K\d{1,2}$/.test(o.position.trim().toUpperCase())) return "position must be a label like K1";
  const out: KaminoInput = { position: o.position.trim().toUpperCase() };
  if (o.repay_usd !== undefined && o.repay_usd !== null) {
    const n = typeof o.repay_usd === "string" ? Number(o.repay_usd) : o.repay_usd;
    if (typeof n !== "number" || !Number.isFinite(n) || n < 0 || n > 1e9) return "repay_usd must be a number of US dollars";
    out.repay_usd = n;
  }
  if (o.repay_token !== undefined && o.repay_token !== null) {
    if (typeof o.repay_token !== "string" || o.repay_token.length > 16) return "repay_token must be a token symbol";
    out.repay_token = o.repay_token.trim();
  }
  return out;
}

const r2 = (x: number) => Math.round(x * 100) / 100;
const pct = (f: number | null) => (f === null ? null : Math.round(f * 10_000) / 100);
const price = (x: number) => (x >= 1 ? r2(x) : Number(x.toPrecision(4)));
const amount = (x: number) => Number(x.toPrecision(6));
const legOut = (l: WeightedLeg) => ({ token: l.symbol, amount: amount(l.amount), price_usd: price(l.price), usd: r2(l.amount * l.price) });

function calcOut(m: KMetrics, solPrice: number | null, s: KState) {
  const sol = solPrice ?? 0;
  const hasSol = [...s.collateral, ...s.debt].some((l) => l.sol);
  const jlp = [...s.collateral, ...s.debt].some((l) => l.partlySol);
  const note =
    m.direction !== null ? null
      : m.distance === 0 ? "already at or past the liquidation threshold"
      : jlp ? "has a JLP leg: no single SOL liquidation price"
      : !hasSol ? "no SOL leg: a SOL move alone does not liquidate it"
      : m.weightedDebt === 0 ? "no debt"
      : "SOL legs on both sides: a SOL move alone does not liquidate it";
  return {
    collateral_usd: r2(m.collateralUsd),
    debt_usd: r2(m.debtUsd),
    weighted_collateral_usd: r2(m.weightedCollateral),
    weighted_debt_usd: r2(m.weightedDebt),
    health: m.health === null ? null : r2(m.health),
    buffer_pct: pct(m.buffer),
    liquidates_if_sol: m.direction === "down" ? "falls" : m.direction === "up" ? "rises" : null,
    liquidates_at_sol_usd: m.liqPrice === null ? null : price(m.liqPrice),
    distance_pct: pct(m.distance),
    sol_move_usd: m.liqPrice === null || !sol ? null : r2(Math.abs(sol - m.liqPrice)),
    note,
  };
}

export interface KaminoCtx {
  /** "K1" → obligation address (the consented wallet's positions, in the order the page lists them). */
  positions: Record<string, string>;
  wallet: string;
  rpc: AskRpc;
}

export type ToolRun = { ok: true; name: string; at: string; result: Record<string, unknown> } | { ok: false; error: string };

export async function runKamino(raw: unknown, ctx: KaminoCtx): Promise<ToolRun> {
  const input = parseKaminoInput(raw);
  if (typeof input === "string") return { ok: false, error: input };
  const address = ctx.positions[input.position];
  if (!address) return { ok: false, error: `no position ${input.position}; the shared wallet has ${Object.keys(ctx.positions).join(", ") || "no Kamino positions"}` };
  let f;
  try {
    f = await readObligation(address, ctx.rpc.gma);
  } catch {
    return { ok: false, error: "could not read this position from chain right now" };
  }
  if (f.obligation.owner !== ctx.wallet) return { ok: false, error: "this position does not belong to the shared wallet" };
  const s = f.state;
  const m = metrics(s);
  const at = new Date(f.readAt).toISOString();
  const result: Record<string, unknown> = {
    position: input.position,
    protocol: "Kamino",
    market: f.obligation.market === KAMINO_MAIN_MARKET ? "Main market" : "another Kamino market",
    fetched: {
      read_at: at,
      oldest_price_at: f.priceTs ? new Date(f.priceTs * 1000).toISOString() : null,
      sol_price_usd: s.solPrice === null ? null : price(s.solPrice),
      collateral: s.collateral.map(legOut),
      debt: s.debt.map(legOut),
    },
    calc: calcOut(m, s.solPrice, s),
  };
  if (input.repay_usd !== undefined) {
    const legs = [...s.debt].sort((a, b) => b.amount * b.price - a.amount * a.price);
    const leg = input.repay_token ? legs.find((l) => l.symbol.toLowerCase() === input.repay_token!.toLowerCase()) : legs[0];
    if (!leg) result.after_repay = { error: legs.length ? `no ${input.repay_token} debt; debt tokens: ${legs.map((l) => l.symbol).join(", ")}` : "no debt to repay" };
    else {
      const debtUsd = leg.amount * leg.price;
      const usd = Math.min(input.repay_usd, debtUsd);
      const tokens = usd / leg.price;
      const m2 = metrics(afterRepay(s, leg.reserve, tokens));
      const c2 = calcOut(m2, s.solPrice, afterRepay(s, leg.reserve, tokens));
      result.after_repay = {
        token: leg.symbol,
        repay_usd: r2(usd),
        repay_amount: amount(tokens),
        capped_at_debt: input.repay_usd > debtUsd,
        ...c2,
        liq_price_change_usd: m.liqPrice !== null && m2.liqPrice !== null ? r2(m2.liqPrice - m.liqPrice) : null,
        distance_change_pct_points: m.distance !== null && m2.distance !== null ? pct(m2.distance - m.distance) : null,
        buffer_change_pct_points: m.buffer !== null && m2.buffer !== null ? pct(m2.buffer - m.buffer) : null,
      };
    }
  }
  return { ok: true, name: `Kamino ${input.position}`, at, result };
}

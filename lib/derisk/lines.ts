// De-risk line of a position row (components/cockpit/DeRiskLine.tsx): for a target distance, the amount each action
// the venue offers needs, its fee and the liquidation price after, plus the protocol's own protection link. The math is
// the open core's (packages/core/src/risk-core/derisk.ts). Pure; the cockpit passes what it has loaded. Loaded after
// the page (./useDeRisk.ts imports it lazily); the types and the target choice are in ./target.ts.
// An option with `open` opens the position's existing action sheet with that amount filled in; the user reviews and signs
// there. Nothing is built, simulated or sent from the line.
import type { AlertProtocol } from "../alerts/defaultLine";
import { targetOf, type DeRiskLine, type LineOption, type TargetChoice } from "./target";
export type { DeRiskLine, LineOption, Prefill, TargetChoice } from "./target";
export { loadTarget, saveTarget, targetOf, TARGET_CHOICES, TARGET_KEY } from "./target";
import { formatUnits, SUPPORTED_COLLATERAL } from "../tx/flow";
import { venueIdOf, type CockpitRow } from "../multi/merge";
import type { VenueState, WalletState } from "../multi/loader";
import type { Marks } from "../jupiter/prices";
import type { LendingRow } from "../lending/rows";
import { hlId, hlPos } from "../hyperliquid/rows";
import { hyperliquidAdd, hyperliquidReduce, jupiterAdd, jupiterReduce, lendingOptions, lendingState, phoenixAdd, type LendingMetric } from "@kroklabs/core/risk-core/derisk";
import { BASE_TAKER } from "@kroklabs/core/hyperliquid/act/math";
import type { JupiterPosition } from "@kroklabs/core/jupiter/positions";
import type { Custody } from "@kroklabs/core/jupiter/layout";
import type { HlReadPosition, HlWallet } from "@kroklabs/core/hyperliquid/wallet";
import type { PositionMarginInputs } from "@kroklabs/core/risk-core/phoenixMath";

/** Where Jupiter Perps positions get take-profit / stop-loss orders (the TP / SL column of the position row; checked
 *  2026-12-10, docs.jup.ag user-docs/trade/perps/positions-and-collateral). */
export const JUPITER_TPSL_URL = "https://jup.ag/perps";
/** Kamino obligation orders: a borrower's own price-triggered deleverage (stop-loss), Kamino's docs page (checked
 *  2026-12-10; each market enables them with its own flag). */
export const KAMINO_ORDERS_URL = "https://docs.kamino.com/curators/markets/obligation-orders";

/** Shown only while the position is closer than the target, with a known distance and not liquidated. */
const below = (state: string, before: number | null, target: number) => state !== "unknown" && state !== "liquidated" && before !== null && before > 0 && before < target;
const line = (protocol: AlertProtocol, target: number, options: LineOption[], extra: Partial<DeRiskLine> = {}): DeRiskLine | null =>
  options.length ? { protocol, target, metric: "distance", sol: false, protect: null, ...extra, options } : null;

export interface JupiterRowInputs {
  p: JupiterPosition;
  custody: Custody;
  collateralCustody: Custody;
  mark: number;
  /** USD per collateral token, as the sheet takes it (the SOL mark, 1 for stables). */
  collateralPrice: number;
  nowSec: number;
}

/** Jupiter Perps: add collateral (SOL / USDC / USDT) and reduce, both in the existing sheet. */
export function jupiterLine(row: Pick<CockpitRow, "state" | "distance">, j: JupiterRowInputs, target: number): DeRiskLine | null {
  const col = SUPPORTED_COLLATERAL[j.collateralCustody.mint];
  if (!j.p.core || !col || !below(row.state, row.distance, target)) return null;
  const s = { core: j.p.core, custody: j.custody, collateralCustody: j.collateralCustody };
  const o = { mark: j.mark, collateralPrice: j.collateralPrice, decimals: col.decimals, nowSec: j.nowSec };
  const out: LineOption[] = [];
  const add = jupiterAdd(s, target, o);
  if (add) out.push({ ...add, symbol: col.symbol, open: { to: "jupiter", action: "add", text: formatUnits(add.units!, col.decimals) } });
  const red = jupiterReduce(s, target, o);
  if (red) out.push({ ...red, share: red.amount, open: { to: "jupiter", action: "reduce", pct: String(Math.round(red.amount * 100)) } });
  return line("jupiter", target, out, { protect: { label: "Jupiter TP/SL", href: JUPITER_TPSL_URL } });
}

/** Hyperliquid: add margin and (cross margin) reduce, in the existing sheet. The taker fee is the base rate; the sheet
 *  reads the account's own rate. */
export function hyperliquidLine(row: Pick<CockpitRow, "state" | "distance">, p: HlReadPosition, target: number): DeRiskLine | null {
  if (!below(row.state, row.distance, target)) return null;
  const pos = hlPos(p, p.asset?.tiers ?? [{ lowerBound: 0, maxLeverage: p.maxLeverage }]);
  const out: LineOption[] = [];
  const add = hyperliquidAdd(pos, target);
  if (add) out.push({ ...add, open: { to: "hyperliquid", action: "add", value: add.amount } });
  const red = hyperliquidReduce(pos, target, BASE_TAKER, p.asset?.szDecimals);
  if (red) out.push({ ...red, share: red.amount / pos.size, open: { to: "hyperliquid", action: "reduce", value: red.amount } });
  return line("hyperliquid", target, out);
}

/** Kamino, marginfi: repay and add collateral in the existing sheet (`canAct`); Jupiter Lend: numbers only. */
export function lendingLine(row: LendingRow, target: number, canAct: boolean): DeRiskLine | null {
  const metric: LendingMetric | null = row.trigger === "sol-down" || row.trigger === "sol-up" ? row.trigger : row.trigger === "hedged" || row.trigger === "no-sol-leg" || row.trigger === "jlp" ? "buffer" : null;
  if (!metric) return null;
  const protocol = row.protocol as AlertProtocol;
  const t = target;
  if (!below(row.state, metric === "buffer" ? row.buffer : row.distance, t)) return null;
  const s = lendingState(row);
  if (!s) return null;
  const out: LineOption[] = lendingOptions(s, t, metric).map((o) => ({
    ...o,
    symbol: o.leg!.symbol,
    open: canAct && o.units !== undefined ? { to: "lending", kind: o.kind === "repay" ? "repay" : "deposit", reserve: o.leg!.reserve, text: formatUnits(o.units, o.leg!.decimals) } : null,
  }));
  const protect = row.protocol === "kamino" ? { label: "Kamino orders", href: KAMINO_ORDERS_URL } : null;
  return line(protocol, t, out, { metric: metric === "buffer" ? "buffer" : "distance", sol: metric !== "buffer", protect });
}

/** Phoenix: collateral to add to the subaccount, numbers only (no Phoenix sheet here). */
export function phoenixLine(row: Pick<CockpitRow, "state" | "distance" | "side" | "markPrice">, inputs: PositionMarginInputs, target: number): DeRiskLine | null {
  if (row.markPrice === null || !below(row.state, row.distance, target)) return null;
  const add = phoenixAdd(inputs, row.side, row.markPrice, target);
  return line("phoenix", target, add ? [{ ...add, open: null }] : []);
}

// ---- every row on screen -----------------------------------------------------------------------------------------------
export interface LineInputs {
  rows: CockpitRow[];
  lending: LendingRow[];
  multi: Record<string, WalletState | undefined>;
  hl: Record<string, VenueState<HlWallet> | undefined>;
  marks: Marks | undefined;
  canAdd: (r: { id: string }) => boolean;
  canActLending: (r: LendingRow) => boolean;
  nowSec: number;
}

/** The lines of every row closer than its target, by row id (perps: CockpitRow.id; lending: LendingRow.rowId). */
export function allLines(a: LineInputs, choice: TargetChoice): Map<string, DeRiskLine> {
  const { multi, hl, marks, nowSec } = a;
  const out = new Map<string, DeRiskLine>();
  for (const r of a.rows) {
    const vid = venueIdOf(r.id);
    let l: DeRiskLine | null = null;
    try {
      if (r.venue === "jupiter" && a.canAdd(r)) {
        const w = multi[r.owner]?.jup.data;
        const p = w?.positions.find((x) => `jup:${x.pubkey}` === vid);
        const custody = p && w?.custodies[p.market], cc = p && w?.custodies[p.collateral];
        const mark = p && marks?.[p.market], cp = p?.collateral === "SOL" ? marks?.SOL : 1;
        if (p && custody && cc && mark && cp) l = jupiterLine(r, { p, custody, collateralCustody: cc, mark, collateralPrice: cp, nowSec }, targetOf(choice, "jupiter"));
      } else if (r.venue === "hyperliquid" && a.canAdd(r)) {
        const p = hl[r.owner]?.data?.positions.find((x) => hlId(x.coin) === vid);
        if (p) l = hyperliquidLine(r, p, targetOf(choice, "hyperliquid"));
      } else if (r.venue === "phoenix") {
        const p = multi[r.owner]?.phx.data?.positions.find((x) => `phx:${x.subaccountIndex}:${x.symbol}` === vid);
        if (p?.mathInputs) l = phoenixLine(r, p.mathInputs, targetOf(choice, "phoenix"));
      }
    } catch {
      l = null; // a position the math cannot plan on shows no line
    }
    if (l) out.set(r.id, l);
  }
  for (const r of a.lending) {
    try {
      const l = lendingLine(r, targetOf(choice, r.protocol), a.canActLending(r));
      if (l) out.set(r.rowId, l);
    } catch {}
  }
  return out;
}

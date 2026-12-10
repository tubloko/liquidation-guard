// Fresh read of one Kamino obligation for an action: the obligation, its market, every reserve it uses, their Scope
// price feeds and the farm user state the action needs. Three getMultipleAccounts (I/O injected). The legs are valued
// exactly as the Borrow positions row (src/lending/wallet.ts kaminoPosition): Scope chain price when it resolves, the
// liquidation threshold / borrow factor of the reserve or of the obligation's elevation group.
import * as K from "../lending/kamino.ts";
import { isPartlySol, isSolGroup, SOL_MINT } from "../lending/groups.ts";
import { tokenSymbol } from "../lending/tokens.ts";
import { parseObligationRefs, parseReserveRefs, type ObligationRefs, type ReserveRefs } from "./accounts.ts";
import { actionFarm, obligationFarmState, type KaminoActionKind } from "./build.ts";
import type { KState, WeightedLeg } from "./math.ts";

export type Gma = (keys: string[]) => Promise<(Uint8Array | null)[]>;

/** Kamino main market's SOL reserve: the SOL reference when the obligation has no SOL leg of its own. */
export const MAIN_SOL_RESERVE = "d4A2prbA2whesmvHaL88BH6Ewn5N4bTSU2Ze8P6Bc4Q";

export interface FreshObligation {
  obligation: ObligationRefs;
  reserves: Map<string, ReserveRefs>;
  /** Decoded amounts / prices (Scope price applied) per reserve. */
  priced: Map<string, K.KReserve>;
  state: KState;
  /** Farm user state per farm address that exists on chain (true) or not (false). */
  farmStates: Map<string, boolean>;
  /** Oldest price used, unix seconds. */
  priceTs: number;
  readAt: number;
}

export async function readObligation(address: string, gma: Gma, kind?: KaminoActionKind): Promise<FreshObligation> {
  const [ob] = await gma([address]);
  if (!ob) throw new Error("Obligation not found (closed?)");
  const obligation = parseObligationRefs(address, ob);
  const keys = [...new Set([...obligation.deposits.map((d) => d.reserve), ...obligation.borrows.map((b) => b.reserve)])];
  const withSol = keys.includes(MAIN_SOL_RESERVE) ? keys : [...keys, MAIN_SOL_RESERVE];
  const b2 = await gma([obligation.market, ...withSol]);
  const market = b2[0];
  if (!market) throw new Error("Lending market not found");
  const reserves = new Map<string, ReserveRefs>();
  const raw = new Map<string, Uint8Array>();
  withSol.forEach((k, i) => {
    const b = b2[i + 1];
    if (!b) {
      if (k !== MAIN_SOL_RESERVE) throw new Error("A reserve of the obligation was not found");
      return;
    }
    raw.set(k, b);
    const r = parseReserveRefs(k, b);
    if (keys.includes(k) && r.market !== obligation.market) throw new Error("A reserve belongs to another market");
    reserves.set(k, r);
  });
  // Scope feeds of every reserve, and the farm user states an action on any leg could need.
  const feeds = [...new Set([...raw.values()].map((b) => K.parseScopeConfig(b).feed).filter((x): x is string => !!x))];
  const farms: string[] = [];
  for (const k of keys) {
    const r = reserves.get(k)!;
    for (const kd of kind ? [kind] : (["repay", "deposit"] as const)) {
      const f = actionFarm(kd, r);
      if (f) farms.push(obligationFarmState(f, address));
    }
  }
  const farmKeys = [...new Set(farms)];
  const b3 = feeds.length + farmKeys.length ? await gma([...feeds, ...farmKeys]) : [];
  const feedBytes = new Map(feeds.map((f, i) => [f, b3[i]]));
  const farmStates = new Map(farmKeys.map((f, i) => [f, !!b3[feeds.length + i]]));

  const priced = new Map<string, K.KReserve>();
  for (const [k, b] of raw) {
    let r = K.parseReserve(k, b);
    const cfg = K.parseScopeConfig(b);
    const feed = cfg.feed ? feedBytes.get(cfg.feed) : null;
    const p = feed ? K.scopeChainPrice(feed, cfg.chain) : null;
    if (p) r = { ...r, price: p.price, priceTs: p.ts };
    priced.set(k, r);
  }
  const groups = K.parseElevationGroups(market);
  if (obligation.elevationGroup && !groups.has(obligation.elevationGroup)) throw new Error("Elevation group not found in the market");
  const g = obligation.elevationGroup ? groups.get(obligation.elevationGroup) : undefined;
  const leg = (reserve: string, amountBase: number, weight: number): WeightedLeg => {
    const r = priced.get(reserve)!;
    if (!(r.price > 0)) throw new Error("A reserve has no price yet");
    return { reserve, mint: r.mint, symbol: tokenSymbol(r.mint, r.name), decimals: r.decimals, price: r.price, weight, amount: amountBase / 10 ** r.decimals, sol: isSolGroup(r.mint), partlySol: isPartlySol(r.mint) || undefined };
  };
  const collateral = obligation.deposits
    .filter((d) => d.ctokens > 0n)
    .map((d) => {
      const r = priced.get(d.reserve)!;
      const total = r.available + r.borrowed - r.fees;
      return leg(d.reserve, r.ctokenSupply ? (Number(d.ctokens) * total) / r.ctokenSupply : 0, g ? g.lt : r.liqThreshold);
    });
  const debt = obligation.borrows
    .filter((b) => b.borrowedSf > 0n)
    .map((b) => {
      const r = priced.get(b.reserve)!;
      const ob2 = K.parseObligation(ob).borrows.find((x) => x.reserve === b.reserve)!;
      return leg(b.reserve, ob2.borrowedSf * (ob2.cumRate ? r.cumBorrowRate / ob2.cumRate : 1), g ? 1 : r.borrowFactor);
    });
  // SOL reference: this market's SOL reserve when the obligation uses one, else the main market's.
  const own = keys.map((k) => priced.get(k)).find((r) => r?.mint === SOL_MINT && r.price > 0);
  const main = priced.get(MAIN_SOL_RESERVE);
  const solRef = own ?? (main && main.mint === SOL_MINT && main.market === K.KAMINO_MAIN_MARKET && main.price > 0 ? main : null);
  const used = keys.map((k) => priced.get(k)!).filter(Boolean);
  return {
    obligation,
    reserves,
    priced,
    state: { collateral, debt, solPrice: solRef?.price ?? null },
    farmStates,
    priceTs: used.length ? Math.min(...used.map((r) => r.priceTs)) : 0,
    readAt: Date.now(),
  };
}

/** The exact debt in base units (borrowed amount with interest accrued to the reserve's last refresh), rounded up. */
export function debtBaseUnits(f: FreshObligation, reserve: string): bigint {
  const l = f.state.debt.find((x) => x.reserve === reserve);
  if (!l) return 0n;
  return BigInt(Math.ceil(l.amount * 10 ** l.decimals));
}

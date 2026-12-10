// One wallet's Jupiter Perps positions from ONE getMultipleAccounts of 12 position PDAs + 6 custodies (SP1: identical
// to perps-api.jup.ag for 149/149 wallets). Pure: the caller does the read (walletAccountKeys lists its keys).
import { CUSTODIES, CUSTODY_SYMBOLS, type CustodySymbol, type MarketSymbol } from "./constants.ts";
import { decodeCustody, decodePosition, type Custody, type PositionCore } from "./layout.ts";
import { walletPositionPdas } from "./pdas.ts";
import { liquidationPrice } from "../risk-core/jupiterMath.ts";
import { instantHourlyCarryUsd, type CumSample } from "../risk-core/jupiterCarry.ts";

export interface JupiterPosition {
  pubkey: string;
  market: MarketSymbol;
  collateral: CustodySymbol;
  side: "long" | "short";
  sizeUsd: number;
  collateralUsd: number;
  entryPrice: number;
  liquidationPrice: number;
  borrowFeeUsd: number;
  closeFeeUsd: number;
  /** size/maxLeverage + close fee + borrow fee (USD): equity below this liquidates (what-if slider). */
  maxLossUsd: number;
  /** ≈ instant carry at current utilisation, USD/h. */
  instantBurnUsdH: number | null;
  /** Exact inputs (chain path only) for what-if / write packages. */
  core: PositionCore | null;
}

export interface JupiterWallet {
  source: "chain" | "api";
  slot: number | null;
  nowSec: number;
  positions: JupiterPosition[];
  /** Custodies by symbol (chain path only). */
  custodies: Partial<Record<CustodySymbol, Custody>>;
  /** cumulativeInterestRate samples for measured carry (chain path only). */
  samples: Partial<Record<CustodySymbol, CumSample>>;
}

const usd = (x: bigint) => Number(x) / 1e6;

/** Pure: builds the wallet view from one getMultipleAccounts result (12 PDAs then 6 custodies). */
export function buildJupiterWallet(owner: string, slot: number, data: (Uint8Array | null)[], nowSec: number): JupiterWallet {
  const pdas = walletPositionPdas(owner);
  if (data.length !== pdas.length + CUSTODY_SYMBOLS.length) throw new Error("unexpected account count");
  const custodies: Partial<Record<CustodySymbol, Custody>> = {};
  const samples: Partial<Record<CustodySymbol, CumSample>> = {};
  CUSTODY_SYMBOLS.forEach((s, i) => {
    const d = data[pdas.length + i];
    if (!d) return;
    const c = decodeCustody(d);
    custodies[s] = c;
    samples[s] = { cum: c.fundingRateState.cumulativeInterestRate, t: c.fundingRateState.lastUpdate };
  });
  const positions: JupiterPosition[] = [];
  pdas.forEach((key, i) => {
    const d = data[i];
    if (!d) return; // PDA never created
    const p = decodePosition(d);
    if (p.sizeUsd === 0n) return; // closed positions keep an account with size 0
    if (p.owner !== owner || p.custody !== CUSTODIES[key.market] || p.collateralCustody !== CUSTODIES[key.collateral])
      throw new Error("position account does not match its seeds");
    const c = custodies[key.market], cc = custodies[key.collateral];
    if (!c || !cc) throw new Error("custody missing");
    const liq = liquidationPrice(p, c, cc, { nowSec: BigInt(nowSec) });
    positions.push({
      pubkey: key.pubkey, market: key.market, collateral: key.collateral, side: p.side,
      sizeUsd: usd(p.sizeUsd), collateralUsd: usd(p.collateralUsd), entryPrice: usd(p.price),
      liquidationPrice: usd(liq.liquidationPrice), borrowFeeUsd: usd(liq.borrowFeeUsd), closeFeeUsd: usd(liq.closeFeeUsd),
      maxLossUsd: usd(liq.maxLossUsd),
      instantBurnUsdH: usd(instantHourlyCarryUsd(p, cc)),
      core: { side: p.side, price: p.price, sizeUsd: p.sizeUsd, collateralUsd: p.collateralUsd, cumulativeInterestSnapshot: p.cumulativeInterestSnapshot },
    });
  });
  return { source: "chain", slot, nowSec, positions, custodies, samples };
}

/** The keys of that one read, in order: the wallet's 12 position PDAs, then the 6 custodies. */
export function walletAccountKeys(owner: string): string[] {
  return [...walletPositionPdas(owner).map((p) => p.pubkey), ...CUSTODY_SYMBOLS.map((s) => CUSTODIES[s])];
}
